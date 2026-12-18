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
  /** A move of the router (a rail link, a node pick): `/org`, `/org?node=…`, `/`. */
  go(to: string): Promise<void>
  /** The home strip's columns, by session id. */
  setColumns(sessions: string[]): Promise<void>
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
  /** Run something the person does, inside act, and wait for the page to rest. */
  run(what: () => void | Promise<void>): Promise<void>
  /** Wait until nothing draws any more. */
  rest(): Promise<void>
  /** Draws since the last call. */
  take(): Draws
  /**
   * Every body under the root run again with no memo holding one back (draw-cause.ts
   * forceEveryDraw: the test file must load React through `wrapReact`), then at rest. The counts
   * it made are dropped.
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

const settle = async (ms: number, rounds: number) => { for (let i = 0; i < rounds; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)) }) }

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
  // The router's pathname as a string, where the build has it (a panel off Home reads its page from it).
  const routePathname = await import('../../../web/src/contexts/RoutePathname').then((m) => m.RoutePathname as (p: { children: ReactNode }) => ReactNode, () => null)
  const { FocusBarProvider } = await import('../../../web/src/contexts/FocusBarContext')
  const { TaskUndoProvider } = await import('../../../web/src/undo/TaskUndoContext')
  const { RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter, useRouteShownSignal } = await import('../../../web/src/contexts/RouteShownContext')
  const { HeldRouteLocation } = await import('../../../web/src/contexts/HeldRouteLocation')
  const { isHomePath } = await import('../../../web/src/utils/home-path')
  const { HOME_AWAY_CLASS } = await import('../../../web/src/utils/home-away')
  const { yieldFullscreen } = await import('../../../web/src/hooks/useFullscreen')
  return {
    MemoryRouter, Routes, Route, useLocation, useNavigate, useSearchParams, SessionPanel, TasksProvider, NotificationProvider, useNotifications,
    ConfirmProvider, useConfirm, routePathname, FocusBarProvider, TaskUndoProvider, RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter,
    useRouteShownSignal, HeldRouteLocation, isHomePath, HOME_AWAY_CLASS, yieldFullscreen,
  }
}

/** Mount the frame with these home columns. The DOM must be installed and `@/api/ws` mocked first. */
export async function mountPanelRig(opts: { columns: string[]; at?: string }): Promise<PanelRig> {
  const g = globalThis as unknown as Record<string, unknown>
  g.__walnutRenderCounts = {}
  const {
    MemoryRouter, Routes, Route, useLocation, useNavigate, useSearchParams, SessionPanel, TasksProvider, NotificationProvider, useNotifications,
    ConfirmProvider, useConfirm, routePathname, FocusBarProvider, TaskUndoProvider, RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter,
    useRouteShownSignal, HeldRouteLocation, isHomePath, HOME_AWAY_CLASS,
  } = await loadPanelModules()
  const commits: Counts = {}
  const onRender = (id: string) => { commits[id] = (commits[id] ?? 0) + 1 }
  const hooks = {
    navigate: null as null | ((to: string) => void),
    setColumns: null as null | ((next: string[]) => void),
    toast: null as null | ((title: string) => void),
    clearToasts: null as null | (() => void),
    toasts: 0,
    confirm: null as null | ((title: string) => void),
  }
  let toastSeq = 0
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
    hooks.navigate = useNavigate()
    const isHome = isHomePath(location.pathname)
    const homeShown = useRouteShownSignal(isHome)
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
    return createElement(MemoryRouter, { initialEntries: [opts.at ?? '/'] }, routePathname ? createElement(routePathname, null, asked) : asked)
  }

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  await act(async () => { root.render(makeTree()) })

  const counts = () => g.__walnutRenderCounts as Counts
  const total = () => Object.values(counts()).reduce((a, b) => a + b, 0) + Object.values(commits).reduce((a, b) => a + b, 0)
  const rest = async () => {
    // Quiet for three rounds in a row: the panel's own reads and their redraws have ended.
    let quiet = 0
    for (let i = 0; i < 60 && quiet < 3; i++) {
      const before = total()
      await settle(30, 2)
      quiet = total() === before ? quiet + 1 : 0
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
    setColumns: async (next) => { await act(async () => { hooks.setColumns!(next) }); await rest() },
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
    redrawAll: async () => {
      forceEveryDraw(true)
      try { await act(async () => { root.render(makeTree()) }) } finally { forceEveryDraw(false) }
      await rest()
      take()
    },
    unmount: async () => { await act(async () => { root.unmount() }); host.remove() },
  }
  take()
  return rig
}
