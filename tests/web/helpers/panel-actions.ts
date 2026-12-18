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
 * history's must not run at all. A bystander may still commit a child of it that shows something
 * the step did change (`bystanderCommits`, said per step and kept as small as measured).
 */
import { click, reactProps } from './panel-dom'
import { emit, net, taskOf } from './panel-net'
import { bodyRuns, type Draws, type PanelRig } from './panel-rig'

/** The page as the test knows it: what it asked for, to check what is shown against. */
export interface World {
  page: 'home' | 'org'
  /** The Org page's node (a session), when one is picked. */
  node: string | null
  columns: string[]
  /** What was typed into each session's composer and not sent. */
  drafts: Map<string, string>
  /** Sessions the fixture holds: for Home's columns, and for the Org page's nodes (kept apart). */
  homeSessions: readonly string[]
  orgSessions: readonly string[]
  /** Whether each task is pinned (a server update flips it). */
  pinned: Map<string, boolean>
  toasts: number
  /** Panels of Home mounted while Home was away: each reads its chat when Home is next on show. */
  mountedAway: Set<string>
  seq: number
}

export interface Step {
  name: string
  /** The panels the step is about (their keys as mounted after it). */
  own: string[]
  /** Commits a bystander may make (a child of it, never its body). */
  bystanderCommits: number
  /** Runs of an own panel's body and its history's together, at most. */
  ownBodyRuns: number
  run(): Promise<void>
  /** Null when the step did what it says; else what is missing (a step that did nothing proves nothing). */
  effect(): string | null
}

/** A panel mounting: its body and its history settle their first reads. */
const MOUNT_RUNS = 24
/** A click inside a mounted panel. */
const CLICK_RUNS = 8
/**
 * Home going away or coming back: a home panel's body does not run, and the composer's controls
 * row under it draws (it reads its page's show, to measure itself again when the page returns).
 */
const HOME_FLIP_COMMITS = 1
/**
 * A task updated by the server, any task: two parts of every panel's header still read the whole
 * task list and draw for it (TaskQuickActions and EditableSessionTitle, through
 * useTasksContextSafe), once for the list and once more when the pins move with it. Known, not
 * fixed here: the bodies do not run. Lower this when those two read their own row.
 */
const TASK_UPDATE_COMMITS = 2

export const panelKey = (where: 'home' | 'org', sid: string) => `${where}:${sid}`
const sidOf = (key: string) => key.slice(key.indexOf(':') + 1)
const fullscreenKeys = (rig: PanelRig) => rig.panels().filter((k) => rig.panel(k)?.classList.contains('open-walnut-fullscreen'))
const routeOf = (w: World) => (w.page === 'home' ? '/' : w.node ? `/org?node=${w.node}` : '/org')
/** The panels on the page that is on show. */
export const shownPanels = (w: World) => (w.page === 'home' ? w.columns.map((s) => panelKey('home', s)) : w.node ? [panelKey('org', w.node)] : [])
const composerOf = (rig: PanelRig, key: string) => rig.panel(key)?.querySelector('textarea.chat-input-textarea') as (HTMLTextAreaElement | null)

export function newWorld(homeSessions: readonly string[], orgSessions: readonly string[], columns: string[]): World {
  return { page: 'home', node: null, columns: [...columns], drafts: new Map(), homeSessions, orgSessions, pinned: new Map(), toasts: 0, mountedAway: new Set(), seq: 0 }
}

const base = (name: string, own: string[] = []): Pick<Step, 'name' | 'own' | 'bystanderCommits' | 'ownBodyRuns'> => ({ name, own, bystanderCommits: 0, ownBodyRuns: CLICK_RUNS })

/**
 * Every kind of step. Each takes the rig and the world and returns the step, or null where it does
 * not apply now (no panel to click, already on that page).
 */
export const STEPS = {
  /** The rail's Org entry: Home goes away behind the Org page. */
  openOrg(rig: PanelRig, w: World): Step | null {
    if (w.page === 'org') return null
    const to = w.node ? `/org?node=${w.node}` : '/org'
    return {
      // A panel of Home that is full screen is part of it: its sheet goes away with its page.
      ...base(`Home to ${to}`, [...(w.node ? [panelKey('org', w.node)] : []), ...fullscreenKeys(rig)]), ownBodyRuns: MOUNT_RUNS, bystanderCommits: HOME_FLIP_COMMITS,
      run: async () => { await rig.go(to); w.page = 'org' },
      effect: () => (w.node && !rig.panel(panelKey('org', w.node)) ? 'the node\'s panel did not mount' : null),
    }
  },
  /** A channel of the Org page picked: the address's search names another node. */
  pickNode(rig: PanelRig, w: World, node: string): Step | null {
    if (w.page !== 'org' || w.node === node) return null
    return {
      ...base(`Org node ${node} picked`, [panelKey('org', node)]), ownBodyRuns: MOUNT_RUNS,
      run: async () => { await rig.go(`/org?node=${node}`); w.node = node },
      effect: () => (rig.panel(panelKey('org', node)) ? null : 'the node\'s panel did not mount'),
    }
  },
  /** The address's search changes by a word no panel reads (another page's own state in the URL). */
  searchOnly(rig: PanelRig, w: World): Step {
    const route = routeOf(w)
    const to = `${route}${route.includes('?') ? '&' : '?'}x=${++w.seq}`
    return { ...base(`the URL's search alone changes (${to})`), run: () => rig.go(to), effect: () => null }
  },
  /** The same address asked for again, as a task link or a session opened on Home does (`navigate('/')` on Home). */
  sameRoute(rig: PanelRig, w: World): Step {
    return { ...base(`the same address again (${routeOf(w)})`), run: () => rig.go(routeOf(w)), effect: () => null }
  },
  /** The rail's Home entry: the Org page leaves, Home is on show again. */
  goHome(rig: PanelRig, w: World): Step | null {
    if (w.page === 'home') return null
    // A panel of Home that is full screen is part of it (its sheet comes back with its page), and
    // one that mounted while Home was away (it reads its chat now).
    const late = [...w.mountedAway]
    return {
      ...base('Org to Home', [...fullscreenKeys(rig), ...late]), bystanderCommits: HOME_FLIP_COMMITS, ownBodyRuns: late.length ? MOUNT_RUNS : CLICK_RUNS,
      run: async () => { await rig.go('/'); w.page = 'home'; w.mountedAway.clear() },
      effect: () => null,
    }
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
  openColumn(rig: PanelRig, w: World): Step | null {
    const next = w.homeSessions.find((s) => !w.columns.includes(s))
    if (!next || w.columns.length >= 4) return null
    const key = panelKey('home', next)
    return {
      ...base(`Home opens a column for ${next}`, [key]), ownBodyRuns: MOUNT_RUNS,
      run: async () => { w.columns.push(next); if (w.page === 'org') w.mountedAway.add(key); await rig.setColumns([...w.columns]) },
      effect: () => (rig.panel(key) ? null : 'the column did not mount'),
    }
  },
  closeColumn(rig: PanelRig, w: World): Step | null {
    if (w.columns.length <= 1) return null
    const gone = w.columns[w.columns.length - 1]!
    return {
      ...base(`Home closes the column of ${gone}`),
      run: async () => { w.columns.pop(); w.mountedAway.delete(panelKey('home', gone)); await rig.setColumns([...w.columns]) },
      effect: () => (rig.panel(panelKey('home', gone)) ? 'the column is still mounted' : null),
    }
  },
  /** Text typed into a panel's composer (React's own handler: linkedom has no input tracker). */
  type(rig: PanelRig, w: World, key: string, text: string): Step | null {
    const box = composerOf(rig, key)
    if (!box || !shownPanels(w).includes(key)) return null
    return {
      ...base(`${key}: typing "${text}"`, [key]),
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
      ...base(`${key}: sending "${text}"`, [key]), ownBodyRuns: MOUNT_RUNS,
      run: async () => { await rig.run(() => click(button)); w.drafts.set(sidOf(key), '') },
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
  /** The server says a task no panel shows was renamed. */
  taskElsewhere(rig: PanelRig, w: World): Step | null {
    const mounted = new Set(rig.panels().map(sidOf))
    const s = [...net.sessions.values()].find((x) => !mounted.has(x.id))
    if (!s) return null
    return {
      ...base('a task shown in no panel is renamed'), bystanderCommits: TASK_UPDATE_COMMITS,
      run: () => rig.run(() => emit('task:updated', { task: { ...taskOf(s), title: `Turn the compost (${++w.seq})`, updated_at: new Date().toISOString() } })),
      effect: () => null,
    }
  },
  /** The server says a task no panel shows was pinned or unpinned. */
  pinElsewhere(rig: PanelRig, w: World): Step | null {
    const mounted = new Set(rig.panels().map(sidOf))
    const s = [...net.sessions.values()].find((x) => !mounted.has(x.id))
    if (!s) return null
    const next = !w.pinned.get(s.taskId)
    return {
      ...base(`a task shown in no panel is ${next ? 'pinned' : 'unpinned'}`), bystanderCommits: TASK_UPDATE_COMMITS,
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
      ...base(`${key}: its task is ${next ? 'pinned' : 'unpinned'}`, [key]), bystanderCommits: TASK_UPDATE_COMMITS,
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
    const late = w.page === 'org' ? [...w.mountedAway] : []
    return {
      ...base(`${key}: a task link in its chat`, [key, ...(w.page === 'org' ? fullscreenKeys(rig) : []), ...late]),
      bystanderCommits: w.page === 'org' ? HOME_FLIP_COMMITS : 0, ownBodyRuns: late.length ? MOUNT_RUNS : CLICK_RUNS,
      run: async () => { await rig.run(() => click(link)); w.page = 'home'; w.mountedAway.clear() },
      effect: () => null,
    }
  },
}

/**
 * What a step broke of the rule, as sentences (none: it held). `ran`: the components that ran
 * during the step, when the test traced them (draw-cause.ts), named beside a bystander's draw.
 */
export function judge(step: Step, draws: Draws, rig: PanelRig, ran?: Record<string, number>): string[] {
  const out: string[] = []
  const who = ran ? `; ran: ${Object.keys(ran).sort().join(', ') || 'nothing that reads a hook'}` : ''
  const why = step.effect()
  if (why) out.push(`${step.name}: ${why}`)
  for (const key of rig.panels()) {
    const runs = bodyRuns(draws, key)
    const commits = draws.commits[key] ?? 0
    if (step.own.includes(key)) {
      if (runs > step.ownBodyRuns) out.push(`${step.name}: ${key} ran its bodies ${runs} times (at most ${step.ownBodyRuns})`)
      continue
    }
    if (runs > 0) out.push(`${step.name}: ${key} is no part of it and ran its bodies ${runs} times`)
    if (commits > step.bystanderCommits) out.push(`${step.name}: ${key} is no part of it and drew ${commits} times (at most ${step.bystanderCommits})${who}`)
  }
  return out
}

/** A step's draws on one line, for the test's log. */
export function drawsLine(step: Step, draws: Draws, rig: PanelRig): string {
  const panels = rig.panels().map((k) => `${k}${step.own.includes(k) ? '*' : ''} bodies ${bodyRuns(draws, k)} commits ${draws.commits[k] ?? 0}`)
  return `${step.name} | ${panels.join(' | ')} | all bodies ${draws.bodies.SessionPanelBody ?? 0}+${draws.bodies.SessionChatHistory ?? 0}`
}
