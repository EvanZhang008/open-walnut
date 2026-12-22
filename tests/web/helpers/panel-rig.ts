/**
 * The app's frame around real session panels, on a DOM (panel-dom.ts), for tests that count what a
 * click draws.
 *
 * Real: SessionPanel and everything under it, the providers the app puts above every page
 * (confirm dialogs, tasks, notifications, focus bar, undo), the router with its pathname provider, and the home
 * page's wrapping exactly as App.tsx builds it (RouteShownContext, the shown signal and its setter,
 * HeldRouteLocation), so Home stays mounted and hidden behind /org as it does in the app.
 * Stand-ins: the home page itself is a strip of columns (one panel each, `home-column`), and the
 * Org page is one panel (`org-node`) for the node the address names (`?node=<session>`). The
 * server is panel-net.ts.
 *
 * Each panel sits in a React Profiler, so a test can ask whether ANYTHING under a panel drew
 * (`commits`), beside the counted bodies (render-count.ts: SessionPanelBody, SessionChatHistory).
 * A panel's key is `home:<session>` or `org:<session>`.
 */
import { act, createElement, memo, Profiler, useState, type ReactNode } from '../../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../../web/node_modules/react-dom/client.js'
import { fakeFetch } from './panel-net'
import { forceEveryDraw } from './draw-cause'
import { advance } from './panel-clock'
import { queuesByPlace, watchQueuedUpdates } from './queued-updates'

type Counts = Record<string, number>

export interface Draws {
  /** Runs of the counted bodies, by name and by instance (`SessionPanelBody@home-column/<session>`, `SessionChatHistory@<session>`). */
  bodies: Counts
  /** React commits with a draw of anything under a panel, by the panel's key. */
  commits: Counts
}

export interface PanelRig {
  host: HTMLElement
  /** The panel element of a key (`home:<session>`, `org:<session>`). */
  panel(key: string): HTMLElement | null
  /** The keys of the panels mounted now. */
  panels(): string[]
  /** A move of the router (a rail link, a node pick): `/org`, `/org?node=<session>`, `/`. */
  go(to: string): Promise<void>
  /** The browser's Back (-1) or Forward (1): the router moves along its own history. */
  goBy(delta: number): Promise<void>
  /** The address the router shows now (pathname and search). */
  address(): string
  /** The home strip's columns, by session id. */
  setColumns(sessions: string[]): Promise<void>
  /** The same, its commit alone: no time passes, so a test reads what that first draw shows (then `rest`). */
  setColumnsNow(sessions: string[]): Promise<void>
  /** A toast, as any part of the app raises one (it stays up until `clearToasts`). */
  toast(title: string): Promise<void>
  /** Every toast on screen dismissed. */
  clearToasts(): Promise<void>
  /** How many toasts are up: a test of toasts checks that one really came. */
  toasts(): number
  /** The app's confirm dialog asked for, as any part of the app asks (it stays up until `dismissConfirm`). */
  confirm(title: string): Promise<void>
  /** Whether the confirm dialog is up. */
  confirmUp(): boolean
  /** The dialog's Cancel key. */
  dismissConfirm(): Promise<void>
  /**
   * A session opened from the task bar: its column joins Home and the router is asked for `/`,
   * in one click (one commit), from whatever page is on show.
   */
  openOnHome(sessions: string[]): Promise<void>
  /** Run something the person does, inside act, and give the page its span (`rest`). */
  run(what: () => void | Promise<void>): Promise<void>
  /** The app's time moves on by a step's span (STEP_SPAN_MS): what a step set off is done when this returns. */
  rest(): Promise<void>
  /** Draws since the last call. */
  take(): Draws
  /**
   * The hook queues of the whole page that hold an update React has not rendered, by component
   * and hook place (queued-updates.ts): how many, and the most updates one of them holds. A state
   * set to the value it holds, which costs its component one more run at its next draw in
   * another lane.
   */
  held(): Record<string, { queues: number; most: number }>
  /**
   * What Home's coming back on show did before its commit ended (inside the layout effect that
   * moves the shown signal): the requests that started there, by path, since the last call.
   */
  takeShowWork(): string[]
  /**
   * Every body under the root run again with no memo holding one back (draw-cause.ts
   * forceEveryDraw: the test file must load React through `wrapReact`), then at rest. The counts
   * it made are dropped: read a step's draws before it.
   */
  redrawAll(): Promise<void>
  unmount(): Promise<void>
}

/** How often a panel's own body and its chat history's ran, for a panel's key. */
export function bodyRuns(draws: Draws, key: string): number {
  const where = key.slice(0, key.indexOf(':'))
  const sid = key.slice(key.indexOf(':') + 1)
  const place = where === 'home' ? 'home-column' : 'org-node'
  return (draws.bodies[`SessionPanelBody@${place}/${sid}`] ?? 0) + (draws.bodies[`SessionChatHistory@${sid}`] ?? 0)
}

/**
 * The app's time a step is given after its click, on the rig's own clock (panel-clock.ts: no real
 * time passes). Longer than every timer through which a panel answers a click or a server's word,
 * and than every poll of a panel, so what the step set off has run when the step is judged, and
 * is judged as that step's. The longest, read at their source (2026-12-18):
 *  - holds: the first check of a chat's place, 3 s and at most 15 s (SessionChatHistory.tsx
 *    FIRST_CHECK_HOLD_MS, FIRST_CHECK_HOLD_MAX_MS); a draft panel's warm-up, 4 s
 *    (DraftPanelWarmup.tsx FALLBACK_DELAY_MS); the slash commands asked again 3 s after a composer
 *    mounts (useSlashCommands.ts RETRY_BACKOFF_MS); an open that never answers given up after 30 s
 *    (utils/session-open-latency.ts MAX_OPEN_WAIT_MS);
 *  - polls: a session's servers, 20 s at the slowest (useSessionServers.ts); its supervision, its
 *    queue and its budget, 15 s each (session-supervision-store.ts, useQueueSync.ts,
 *    useSessionBudgetUsage.ts); the git status kept alive, 30 s (session-git-store.ts).
 * A timer set for longer than this is noted where it is set (panel-clock.ts `longTimers`), and
 * the draw tests list each with why no step waits for it (session-panel-draws.test.ts
 * LONG_TIMERS): a new one, or one of these grown, fails there.
 */
export const STEP_SPAN_MS = 32_000
/**
 * The app's time moves on by this much between two commits (React commits what the timers of a
 * slice set when the slice ends): finely while a click's own holds end, then by the second.
 */
const FINE_SLICE_MS = 250
const FINE_FOR_MS = 5_000
const SLICE_MS = 1_000

/**
 * The app's modules the rig is made of, loaded once. A test file calls this at its top level
 * (after installPanelDom, with `@/api/ws` mocked): the first import of the app takes long on a
 * loaded host, and no hook limit applies there (tests/web/before-all-cold-import-ratchet.test.ts).
 */
export function loadPanelModules() {
  return (loaded ??= loadModules())
}
let loaded: ReturnType<typeof loadModules> | null = null

async function loadModules() {
  const g = globalThis as unknown as Record<string, unknown>
  g.fetch = fakeFetch
  g.__walnutRenderCounts = {}
  const { MemoryRouter, Routes, Route, useLocation, useNavigate, useSearchParams } = await import('../../../web/node_modules/react-router-dom')
  const { SessionPanel } = await import('../../../web/src/components/sessions/SessionPanel')
  const { TasksProvider } = await import('../../../web/src/contexts/TasksContext')
  const { NotificationProvider, useNotifications } = await import('../../../web/src/contexts/notifications')
  const { ConfirmProvider, useConfirm } = await import('../../../web/src/hooks/useConfirm')
  // The parts a panel loads on first use (its Files view), loaded now: a first use then draws them
  // in the step that asks, not whenever the module arrives.
  await Promise.all([import('../../../web/src/components/sessions/SessionFileExplorer'), import('../../../web/src/components/sessions/SessionChangedTab')])
  const { RoutePathname } = await import('../../../web/src/contexts/RoutePathname')
  // As the app starts it (console-boot.ts): the boxes of one draft follow each other, in this
  // window and across windows. The server's drafts are asked for in the background.
  const { initDraftSync } = await import('../../../web/src/utils/drafts')
  await initDraftSync({ firstRead: 'background' })
  const { FocusBarProvider } = await import('../../../web/src/contexts/FocusBarContext')
  const { TaskUndoProvider } = await import('../../../web/src/undo/TaskUndoContext')
  const { RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter, useRouteShownSignal } = await import('../../../web/src/contexts/RouteShownContext')
  const { HeldRouteLocation } = await import('../../../web/src/contexts/HeldRouteLocation')
  const { isHomePath } = await import('../../../web/src/utils/home-path')
  const { HOME_AWAY_CLASS } = await import('../../../web/src/utils/home-away')
  const { yieldFullscreen } = await import('../../../web/src/hooks/useFullscreen')
  return {
    MemoryRouter, Routes, Route, useLocation, useNavigate, useSearchParams, SessionPanel, TasksProvider, NotificationProvider, useNotifications,
    ConfirmProvider, useConfirm, RoutePathname, FocusBarProvider, TaskUndoProvider, RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter,
    useRouteShownSignal, HeldRouteLocation, isHomePath, HOME_AWAY_CLASS, yieldFullscreen,
  }
}

/** Mount the frame with these home columns. The DOM must be installed and `@/api/ws` mocked first. */
export async function mountPanelRig(opts: { columns: string[]; at?: string }): Promise<PanelRig> {
  const g = globalThis as unknown as Record<string, unknown>
  g.__walnutRenderCounts = {}
  const {
    MemoryRouter, Routes, Route, useLocation, useNavigate, useSearchParams, SessionPanel, TasksProvider, NotificationProvider, useNotifications,
    ConfirmProvider, useConfirm, RoutePathname, FocusBarProvider, TaskUndoProvider, RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter,
    useRouteShownSignal, HeldRouteLocation, isHomePath, HOME_AWAY_CLASS,
  } = await loadPanelModules()
  const commits: Counts = {}
  const onRender = (id: string) => { commits[id] = (commits[id] ?? 0) + 1 }
  const hooks = {
    navigate: null as null | ((to: string | number) => void),
    address: '',
    setColumns: null as null | ((next: string[]) => void),
    toast: null as null | ((title: string) => void),
    clearToasts: null as null | (() => void),
    toasts: 0,
    confirm: null as null | ((title: string) => void),
  }
  let toastSeq = 0

  // Home's shown signal, with its `set(true)` timed: a request that starts before `set` returns
  // started inside the commit that shows Home (the signal is moved in a layout effect), before the
  // frame is painted. What a watcher starts after the commit starts in a later task, outside it.
  const showWork: string[] = []
  let showing = false
  const watched = new WeakSet<object>()
  const watchShow = <S extends { set(shown: boolean): void }>(signal: S): S => {
    if (watched.has(signal)) return signal
    watched.add(signal)
    const set = signal.set.bind(signal)
    signal.set = (shown: boolean) => {
      if (!shown) return set(shown)
      showing = true
      try { set(shown) } finally { showing = false }
    }
    return signal
  }
  const realFetch = g.fetch as (input: unknown, init?: unknown) => Promise<Response>
  g.fetch = (input: unknown, init?: unknown) => {
    if (showing) showWork.push(String(typeof input === 'string' ? input : (input as { url?: string }).url ?? input).replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, ''))
    return realFetch(input, init)
  }
  // One identity each for the page's life, as the home page hands its columns (useLeanCallback there).
  const noop = () => {}

  // Each panel's frame is a memo of its session alone: a draw of the rig's own Home or Org page
  // (a column added, the search read again) reaches no panel's Profiler, as the app's pages hand
  // their panels the same props.
  const HomeColumn = memo(function RigHomeColumn({ sid }: { sid: string }) {
    return createElement('div', { className: 'main-page-session-column', 'data-rig-panel': `home:${sid}` },
      createElement(Profiler, { id: `home:${sid}`, onRender },
        createElement(SessionPanel, {
          sessionId: sid, viewPlace: 'home-column', locked: false, onToggleLock: noop, onMinimize: noop, onTaskCompleted: noop,
          onClose: noop, onLocateTask: noop, onOpenTaskDetail: noop, onSessionClick: noop, onSessionReplaced: noop, onOpenForkDraft: noop,
          phoneLayer: false,
        })))
  })

  const Home = memo(function RigHome() {
    const [columns, setColumns] = useState(opts.columns)
    hooks.setColumns = setColumns
    return createElement('div', { className: 'main-page-content-row' }, columns.map((sid) => createElement(HomeColumn, { key: sid, sid })))
  })

  const OrgPanel = memo(function RigOrgPanel({ sid }: { sid: string }) {
    return createElement('div', { className: 'org-node-detail', 'data-rig-panel': `org:${sid}` },
      createElement(Profiler, { id: `org:${sid}`, onRender },
        createElement(SessionPanel, { sessionId: sid, viewPlace: 'org-node', embedded: true, onSessionClick: noop })))
  })

  function OrgNode() {
    const [params] = useSearchParams()
    const sid = params.get('node')
    return sid ? createElement(OrgPanel, { sid }) : null
  }

  function Notifier(): null {
    const { notify, dismissToast, toasts } = useNotifications()
    hooks.toasts = toasts.length
    // A hint that toasts and is kept nowhere, on its own clock so it stays up until dismissed.
    hooks.toast = (title) => { const id = `rig-toast-${++toastSeq}`; notify({ kind: 'hint', severity: 'info', toastReason: 'failure', title, persistent: false, ownClock: true, id, dedupKey: id } as never) }
    hooks.clearToasts = () => { for (const t of toasts) dismissToast(t.id) }
    return null
  }

  function Confirmer(): null {
    const confirm = useConfirm()
    hooks.confirm = (title) => { void confirm({ title }) }
    return null
  }

  function Shell(): ReactNode {
    const location = useLocation()
    hooks.navigate = useNavigate() as (to: string | number) => void
    hooks.address = `${location.pathname}${location.search}`
    const isHome = isHomePath(location.pathname)
    const homeShown = watchShow(useRouteShownSignal(isHome))
    return createElement('div', { className: 'app-content-area' },
      createElement('div', { className: isHome ? 'main-page-wrapper' : `main-page-wrapper ${HOME_AWAY_CLASS}`, 'aria-hidden': isHome ? undefined : true },
        createElement(RouteShownSignalSetter, { signal: homeShown, shown: isHome }),
        createElement(RouteShownContext.Provider, { value: isHome },
          createElement(RouteShownSignalContext.Provider, { value: homeShown },
            createElement(HeldRouteLocation, null, createElement(Home))))),
      createElement('div', { className: 'app-routed-page' },
        createElement(Routes, null,
          createElement(Route, { path: '/', element: null }),
          createElement(Route, { path: '/org', element: createElement(OrgNode) }))))
  }

  // New elements on every call: drawn again, every component under the root is asked (redrawAll).
  const makeTree = () => {
    const app = createElement(TasksProvider, null,
      createElement(NotificationProvider, null,
        createElement(FocusBarProvider, null,
          createElement(TaskUndoProvider, null, createElement(Notifier), createElement(Confirmer), createElement(Shell)))))
    // As main.tsx nests them: the router, its pathname, the confirm dialogs, then the app.
    const asked = createElement(ConfirmProvider, null, app)
    return createElement(MemoryRouter, { initialEntries: [opts.at ?? '/'] }, createElement(RoutePathname, null, asked))
  }

  const host = document.createElement('div')
  document.body.appendChild(host)
  // Before the first commit: the reader knows a root from the commits it hears.
  const queued = watchQueuedUpdates()
  const root: Root = createRoot(host)
  await act(async () => { root.render(makeTree()) })

  const counts = () => g.__walnutRenderCounts as Counts
  const rest = async () => {
    for (let at = 0; at < STEP_SPAN_MS;) {
      const slice = Math.min(at < FINE_FOR_MS ? FINE_SLICE_MS : SLICE_MS, STEP_SPAN_MS - at)
      await act(async () => { await advance(slice) })
      at += slice
    }
  }
  await rest()

  const take = (): Draws => {
    const bodies = { ...counts() }
    const under = { ...commits }
    for (const k of Object.keys(counts())) delete counts()[k]
    for (const k of Object.keys(commits)) delete commits[k]
    return { bodies, commits: under }
  }

  const rig: PanelRig = {
    host,
    panel: (key) => host.querySelector(`[data-rig-panel="${key}"] .session-panel`) as HTMLElement | null,
    panels: () => [...host.querySelectorAll('[data-rig-panel]')].map((el) => el.getAttribute('data-rig-panel')!),
    go: async (to) => { await act(async () => { hooks.navigate!(to) }); await rest() },
    goBy: async (delta) => { await act(async () => { hooks.navigate!(delta) }); await rest() },
    address: () => hooks.address,
    setColumns: async (next) => { await act(async () => { hooks.setColumns!(next) }); await rest() },
    setColumnsNow: async (next) => { await act(async () => { hooks.setColumns!(next) }) },
    openOnHome: async (next) => { await act(async () => { hooks.setColumns!(next); hooks.navigate!('/') }); await rest() },
    toast: async (title) => { await act(async () => { hooks.toast!(title) }); await rest() },
    clearToasts: async () => { await act(async () => { hooks.clearToasts!() }); await rest() },
    toasts: () => hooks.toasts,
    confirm: async (title) => { await act(async () => { hooks.confirm!(title) }); await rest() },
    confirmUp: () => document.body.querySelector('.app-modal.wn-dialog') !== null,
    dismissConfirm: async () => {
      const cancel = document.body.querySelector('.app-modal.wn-dialog .app-modal-actions .btn-ghost')
      if (cancel) await act(async () => { cancel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
      await rest()
    },
    run: async (what) => { await act(async () => { await what() }); await rest() },
    rest,
    take,
    held: () => queuesByPlace(queued.read()),
    takeShowWork: () => showWork.splice(0),
    redrawAll: async () => {
      forceEveryDraw(true)
      try { await act(async () => { root.render(makeTree()) }) } finally { forceEveryDraw(false) }
      await rest()
      take()
    },
    unmount: async () => { await act(async () => { root.unmount() }); queued.stop(); host.remove(); g.fetch = realFetch },
  }
  take()
  return rig
}
