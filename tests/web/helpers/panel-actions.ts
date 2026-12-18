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
 * history's must not run at all, and no other component under it but those the step names
 * (`bystanderRuns`: a child that shows something the step did change, kept as few as measured).
 */
import { RAN_FOR_NOTHING } from './draw-cause'
import { click, reactProps, setMedia } from './panel-dom'
import { emit, net, taskOf } from './panel-net'
import { bodyRuns, type Draws, type PanelRig } from './panel-rig'

/** The page as the test knows it: what it asked for, to check what is shown against. */
export interface World {
  page: 'home' | 'org'
  /** The Org page's node (a session) as its address last named it; kept while Home is on show, where the rail's Org entry goes back to it. */
  node: string | null
  columns: string[]
  /** What was typed into each session's composer and not sent, and the panel it was last typed in (a session may have two). */
  drafts: Map<string, string>
  typedIn: Map<string, string>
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

export interface Step {
  name: string
  /** The panels the step is about (their keys as mounted after it). A panel of the same session as one of them is about it too. */
  own: string[]
  /** Runs of an own panel's body and its history's together, at most. */
  ownRuns(key: string): number
  /** Commits a bystander may make (a child of it, never its body). */
  bystanderCommits: number
  /** The components that may run under a bystander, by name: a child that shows what the step changed. Any other name is a fault. */
  bystanderRuns: readonly string[]
  /** Message rows a bystander may draw: 0, or 'each once' where every row shows what the step changed. */
  bystanderRows: 0 | 'each once'
  run(): Promise<void>
  /** Null when the step did what it says; else what is missing (a step that did nothing proves nothing). */
  effect(): string | null
}

/**
 * How often a panel a step is about may run its body and its history's together: what was measured
 * (2026-12-18, both test files) and a small margin, so a panel that starts running its body six
 * times for a click fails here.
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

const NONE: readonly string[] = []
/**
 * Home going away or coming back: a home panel's body does not run, and the composer's controls
 * row under it draws (it reads its page's show, to measure itself again when the page returns).
 */
const HOME_FLIP_COMMITS = 1
const HOME_FLIP_RUNS: readonly string[] = ['ComposerControlsBarBody']
/**
 * A task updated by the server, any task: two parts of every panel's header still read the whole
 * task list and draw for it (TaskQuickActions and EditableSessionTitle, through
 * useTasksContextSafe), once for the list and once more when the pins move with it. Known, not
 * fixed here: the bodies do not run. Lower this when those two read their own row.
 */
const TASK_UPDATE_COMMITS = 2
const TASK_UPDATE_RUNS: readonly string[] = ['EditableSessionTitle', 'TaskQuickActions']
/**
 * The task a message names (a task link) renamed: every message row of every chat draws once,
 * with what a row holds, beside the two header parts above. A row reads the names of the tasks it
 * links to from one store with one version for all names (stores/entity-label-store.ts,
 * `useEntityLabelsVersion` in SessionMessage.tsx): a name some row shows changed, so all rows are
 * asked. The store moves only for a name that is on show somewhere, so a task no chat names costs
 * no row (step `taskElsewhere`). Known, not fixed here: lower `bystanderRows` to the rows that
 * name the task when a row hears its own names alone.
 */
const LINKED_TASK_COMMITS = 2
const LINKED_TASK_RUNS: readonly string[] = [...TASK_UPDATE_RUNS, 'SessionMessageBubble', 'StableMarkdownBody', 'SubtaskPill', 'SideQuestionDrawerBody']

/**
 * The wall minute turning (utils/minute-clock.ts): the parts of a panel that show a time relative
 * to now draw to move their label. None is listed yet: a chat at rest in the fixture shows none
 * (a closed cron card drew each minute until 2026-12-18).
 */
const MINUTE_COMMITS = 0
const MINUTE_RUNS: readonly string[] = NONE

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
const composerOf = (rig: PanelRig, key: string) => rig.panel(key)?.querySelector('textarea.chat-input-textarea') as (HTMLTextAreaElement | null)

export function newWorld(homeSessions: readonly string[], orgSessions: readonly string[], columns: string[]): World {
  return { page: 'home', node: null, columns: [...columns], drafts: new Map(), typedIn: new Map(), homeSessions, orgSessions, pinned: new Map(), toasts: 0, mountedAway: new Set(), trail: ['/'], at: 0, phone: false, layoutMovedAway: false, seq: 0 }
}

const base = (name: string, own: string[] = [], runs = CLICK_RUNS): Pick<Step, 'name' | 'own' | 'bystanderCommits' | 'bystanderRuns' | 'bystanderRows' | 'ownRuns'> => ({ name, own, bystanderCommits: 0, bystanderRuns: NONE, bystanderRows: 0, ownRuns: () => runs })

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
 * controls row under it draws, on any other move nothing does.
 */
function move(rig: PanelRig, w: World, name: string, to: string, how: () => Promise<void>, also: string[] = []): Step {
  const page = pageOf(to)
  const node = page === 'org' ? nodeOf(to) : null
  const flips = page !== w.page
  const mounts = node && !(w.page === 'org' && w.node === node) ? [panelKey('org', node)] : []
  const late = flips && page === 'home' ? [...w.mountedAway] : []
  const heavy = new Set([...mounts, ...late])
  return {
    name, own: [...mounts, ...(flips ? fullscreenKeys(rig) : []), ...late, ...also],
    ownRuns: (key) => (heavy.has(key) ? MOUNT_RUNS : CLICK_RUNS),
    // Home back on show after the window's layout changed behind it: the controls row measures
    // itself again and lays itself out for what it finds, one draw more.
    bystanderCommits: flips ? HOME_FLIP_COMMITS + (page === 'home' && w.layoutMovedAway ? 1 : 0) : 0,
    bystanderRuns: flips ? HOME_FLIP_RUNS : NONE,
    bystanderRows: 0,
    run: async () => {
      await how()
      w.page = page
      if (page === 'org') w.node = node
      else { w.mountedAway.clear(); w.layoutMovedAway = false }
    },
    effect: () => (rig.address() !== to ? `the address is ${rig.address()}, not ${to}` : mounts.length && !rig.panel(mounts[0]!) ? 'the node\'s panel did not mount' : null),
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
      ...base('a toast is raised'),
      run: async () => { await rig.toast(`The beans are watered (${++w.seq})`); w.toasts += 1 },
      effect: () => (rig.toasts() === w.toasts ? null : `${rig.toasts()} toasts are up, not ${w.toasts}`),
    }
  },
  clearToasts(rig: PanelRig, w: World): Step | null {
    if (w.toasts === 0) return null
    return {
      ...base('every toast is dismissed'),
      run: async () => { await rig.clearToasts(); w.toasts = 0 },
      effect: () => (rig.toasts() === 0 ? null : `${rig.toasts()} toasts are still up`),
    }
  },
  /** The app's confirm dialog asked for by something that is no panel's, then cancelled. */
  confirmAsk(rig: PanelRig, w: World): Step | null {
    if (rig.confirmUp()) return null
    let seen = false
    return {
      ...base('a confirm dialog opens and is cancelled'),
      run: async () => { await rig.confirm(`Clear the compost log? (${++w.seq})`); seen = rig.confirmUp(); await rig.dismissConfirm() },
      effect: () => (!seen ? 'the dialog did not open' : rig.confirmUp() ? 'the dialog is still up' : null),
    }
  },
  /** The app's confirm dialog asked for and left up: the steps after it run with a dialog over the page. */
  confirmOpen(rig: PanelRig, w: World): Step | null {
    if (rig.confirmUp()) return null
    return {
      ...base('a confirm dialog opens and stays up'),
      run: () => rig.confirm(`Empty the water butt? (${++w.seq})`),
      effect: () => (rig.confirmUp() ? null : 'the dialog did not open'),
    }
  },
  confirmCancel(rig: PanelRig): Step | null {
    if (!rig.confirmUp()) return null
    return {
      ...base('the confirm dialog is cancelled'),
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
      ...base(`${key}: the Files chip`, [key, ...fullscreenKeys(rig)]),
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
      ...base(`${key}: the expand key`, [key, ...fullscreenKeys(rig)]),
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
      ...base('the full screen backdrop', held),
      run: () => rig.run(() => click(backdrop)),
      effect: () => (fullscreenKeys(rig).length === 0 ? null : 'a panel is still full screen'),
    }
  },
  /** A column opened on Home lets every full screen sheet go (useFullscreen.tsx yieldFullscreen). */
  yieldFullscreen(rig: PanelRig, leave: (reason: string) => void): Step | null {
    const held = fullscreenKeys(rig)
    if (!held.length) return null
    return {
      ...base('full screen yields to a column', held),
      run: () => rig.run(() => leave('column-open')),
      effect: () => (fullscreenKeys(rig).length === 0 ? null : 'a panel is still full screen'),
    }
  },
  /** Another chat opened in a new column of Home. */
  openColumn(rig: PanelRig, w: World, sid?: string): Step | null {
    const next = sid ?? w.homeSessions.find((s) => !w.columns.includes(s))
    if (!next || w.columns.includes(next) || w.columns.length >= 4) return null
    const key = panelKey('home', next)
    return {
      ...base(`Home opens a column for ${next}`, [key], MOUNT_RUNS),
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
      ...base(`Home closes the column of ${gone}${held ? ' (full screen)' : ''}`),
      run: async () => { w.columns = w.columns.filter((s) => s !== gone); w.mountedAway.delete(key); await rig.setColumns([...w.columns]) },
      effect: () => (rig.panel(key) ? 'the column is still mounted' : null),
    }
  },
  /** Text typed into a panel's composer (React's own handler: linkedom has no input tracker). */
  type(rig: PanelRig, w: World, key: string, text: string): Step | null {
    const box = composerOf(rig, key)
    if (!box || !shownPanels(w).includes(key)) return null
    return {
      ...base(`${key}: typing "${text}"`, [key], TYPE_RUNS),
      run: () => rig.run(() => {
        box.value = text
        ;(reactProps(box).onChange as (e: unknown) => void)({ target: box, currentTarget: box })
        w.drafts.set(sidOf(key), text)
        w.typedIn.set(sidOf(key), key)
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
      ...base(`${key}: sending "${text}"`, [key], SEND_RUNS),
      run: async () => { await rig.run(() => click(button)); w.drafts.set(sidOf(key), ''); w.typedIn.set(sidOf(key), key) },
      effect: () => (sent() > before ? null : 'nothing was sent'),
    }
  },
  /** The server says a session no panel shows changed its status. */
  elsewhereStatus(rig: PanelRig): Step {
    return {
      ...base('a session shown nowhere changes its status'),
      run: () => rig.run(() => emit('session:status-changed', { sessionId: 'sess-elsewhere', process_status: 'running', work_status: 'in_progress' })),
      effect: () => null,
    }
  },
  /** The server says a task no panel shows was renamed (and no chat names: the fixture's linked task is another step's). */
  taskElsewhere(rig: PanelRig, w: World): Step | null {
    const s = elsewhere(rig)
    if (!s) return null
    return {
      ...base('a task shown in no panel is renamed'), bystanderCommits: TASK_UPDATE_COMMITS, bystanderRuns: TASK_UPDATE_RUNS,
      run: () => rig.run(() => emit('task:updated', { task: { ...taskOf(s), title: `Turn the compost (${++w.seq})`, updated_at: new Date().toISOString() } })),
      effect: () => null,
    }
  },
  /**
   * The server says the task every chat names in its last answer was renamed: the row that names
   * it draws in each chat (its bubble and what the bubble holds), and no other row, and no body.
   */
  linkedTaskRenamed(rig: PanelRig, w: World): Step | null {
    const s = net.linked ? net.sessions.get(net.linked) : undefined
    if (!s || rig.panels().some((k) => sidOf(k) === s.id)) return null
    const title = `Net the brassicas (${++w.seq})`
    return {
      ...base('the task every chat names in a message is renamed'), bystanderCommits: LINKED_TASK_COMMITS, bystanderRuns: LINKED_TASK_RUNS, bystanderRows: 'each once',
      run: () => rig.run(() => emit('task:updated', { task: { ...taskOf(s), title, updated_at: new Date().toISOString() } })),
      effect: () => null,
    }
  },
  /** The server says a task no panel shows was pinned or unpinned. */
  pinElsewhere(rig: PanelRig, w: World): Step | null {
    const s = elsewhere(rig)
    if (!s) return null
    const next = !w.pinned.get(s.taskId)
    return {
      ...base(`a task shown in no panel is ${next ? 'pinned' : 'unpinned'}`), bystanderCommits: TASK_UPDATE_COMMITS, bystanderRuns: TASK_UPDATE_RUNS,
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
      ...base(`${key}: its task is ${next ? 'pinned' : 'unpinned'}`, [key]), bystanderCommits: TASK_UPDATE_COMMITS, bystanderRuns: TASK_UPDATE_RUNS,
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
      ...base(`the window says "${word}"`),
      run: () => rig.run(() => {
        // Another tab wrote a key no chat reads.
        window.dispatchEvent(word === 'storage' ? new StorageEvent('storage', { key: 'garden-shed-light', newValue: 'on', oldValue: null, storageArea: localStorage }) : new Event(word))
      }),
      effect: () => null,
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
      ...base(`${key}: its task menu ${was === 'true' ? 'closed' : 'opened'}`, [key]),
      run: () => rig.run(() => click(first)),
      effect: () => (button()?.getAttribute('aria-expanded') !== was ? null : 'the menu did not change'),
    }
  },
  /** The window turns as narrow as a phone, or wide again: one thing every panel shows, so every panel is part of it. */
  phoneLayout(rig: PanelRig, w: World, query: string): Step {
    const next = !w.phone
    return {
      ...base(`the window is ${next ? 'as narrow as a phone' : 'wide again'}`, rig.panels(), LAYOUT_RUNS),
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
      ...base('the minute turns'), bystanderCommits: MINUTE_COMMITS, bystanderRuns: MINUTE_RUNS,
      run: async () => { await rig.run(advance); await rig.longRest() },
      effect: () => (ticked() ? null : 'the app\'s minute clock did not tick'),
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
      ...base('the tab goes to the background and comes back', rig.panels(), TAB_BACK_RUNS),
      run: async () => { await rig.run(() => set('hidden')); await rig.run(() => set('visible')) },
      effect: () => (doc.visibilityState === 'visible' ? null : 'the tab is still in the background'),
    }
  },
}

/**
 * What a step broke of the rule, as sentences (none: it held).
 *  - `ran`: every component that ran since the step began, by the panel it sits under
 *    (draw-cause.ts `takeDrawers`: each panel is in a React Profiler of its own key).
 *  - `when`: 'after' for what drew once the step had come to rest and before the next began. It is
 *    read against the same step: no window between two steps goes unread.
 * A bystander ran no component but those the step names (`bystanderRuns`): its body and its chat
 * history's are never among them. A component the step names may also have run for nothing (its
 * body ran and kept what it had); any other that did is named as such. A commit in which no
 * component ran under the panel is no draw (React passed through it: draw-cause.ts takePasses).
 */
export function judge(step: Step, draws: Draws, rig: PanelRig, ran: Record<string, Record<string, number>>, when: 'step' | 'after' = 'step'): string[] {
  const out: string[] = []
  const name = when === 'step' ? step.name : `${step.name} (after it came to rest)`
  const why = when === 'step' ? step.effect() : null
  if (why) out.push(`${name}: ${why}`)
  const ownSids = new Set(step.own.map(sidOf))
  for (const key of rig.panels()) {
    const commits = draws.commits[key] ?? 0
    const names = Object.keys(ran[key] ?? {}).sort()
    if (ownSids.has(sidOf(key))) {
      // A panel of the session the step is about, in whatever place: the history's count is by
      // session, so two panels of one session are held to twice the runs between them.
      const twins = rig.panels().filter((k) => sidOf(k) === sidOf(key)).length
      const most = Math.max(...step.own.filter((k) => sidOf(k) === sidOf(key)).map((k) => step.ownRuns(k))) * twins
      const runs = bodyRuns(draws, key)
      if (runs > most) out.push(`${name}: ${key} ran its bodies ${runs} times (at most ${most})`)
      continue
    }
    // Its own body by its place; its history by its session, or, where another panel shows the
    // same session, by whether the history ran under this panel at all.
    const twin = rig.panels().some((k) => k !== key && sidOf(k) === sidOf(key))
    const runs = (draws.bodies[`SessionPanelBody@${placeOf(key)}/${sidOf(key)}`] ?? 0)
      + (twin ? (names.includes('SessionChatHistory') ? 1 : 0) : draws.bodies[`SessionChatHistory@${sidOf(key)}`] ?? 0)
    if (runs > 0) out.push(`${name}: ${key} is no part of it and ran its bodies ${runs} times`)
    const rows = twin ? 0 : draws.bodies[`SessionMessageBubble@${sidOf(key)}`] ?? 0
    const mostRows = step.bystanderRows === 0 ? 0 : rig.panel(key)?.querySelectorAll(MESSAGE_ROW).length ?? 0
    if (rows > mostRows) out.push(`${name}: ${key} is no part of it and drew its message rows ${rows} times (at most ${mostRows}${step.bystanderRows === 0 ? '' : ': each row it shows, once'})`)
    const extra = names.filter((n) => !step.bystanderRuns.includes(n.replace(RAN_FOR_NOTHING, '')))
    if (extra.length) out.push(`${name}: ${key} is no part of it and these ran under it: ${extra.join(', ')}${step.bystanderRuns.length ? ` (allowed: ${step.bystanderRuns.join(', ')})` : ''}`)
    if (names.length && commits > step.bystanderCommits) out.push(`${name}: ${key} is no part of it and drew ${commits} times (at most ${step.bystanderCommits}); ran: ${names.join(', ')}`)
  }
  return out
}

const placeOf = (key: string) => (key.startsWith('home:') ? 'home-column' : 'org-node')

/** A step's draws on one line, for the test's log. */
export function drawsLine(step: Step, draws: Draws, rig: PanelRig): string {
  const panels = rig.panels().map((k) => `${k}${step.own.includes(k) ? '*' : ''} bodies ${bodyRuns(draws, k)} commits ${draws.commits[k] ?? 0}`)
  return `${step.name} | ${panels.join(' | ')} | all bodies ${draws.bodies.SessionPanelBody ?? 0}+${draws.bodies.SessionChatHistory ?? 0}`
}
