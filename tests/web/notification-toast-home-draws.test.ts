/**
 * A toast shown or taken down draws neither Home nor its task list.
 *
 * The notifications' whole value (useNotifications) is new with every toast shown or taken down
 * and every record of the feed, and whoever reads it draws then. Home (MainPage), its task list
 * (TodoPanel) and the hooks their bodies call read it for `notify` and `dismissToast` alone.
 * 2026-12-18, in a browser on the heavy page: one toast shown and taken down 3 s later while he
 * typed in a chat's composer drew Home twice and its list twice, between his keys. They read the
 * actions alone now (useNotificationActions, web/src/contexts/notifications/notification-context.ts),
 * one value for the provider's whole life.
 *
 * tests/web/notification-actions-readers.test.ts holds, by its source, a reader that takes only
 * actions in the form `const { ... } = useNotifications()`. Two things are kept here:
 *
 *  1. Mounted with the real provider and real React: MainPage and TodoPanel, as far as the
 *     notifications go, draw 0 times each for a toast shown and taken down, and for a record of
 *     the feed. Each stand-in is named for its component (the names the app's own draw counts
 *     and its logs use) and calls the very notification hooks that the component's file, and the
 *     files of the hooks its body calls, name in their source: a file that goes back to the
 *     whole context is red here with the draws it brought.
 *  2. The class, read off the source of web/src in every spelling of the two hooks that hand the
 *     whole value (useNotifications and useOptionalNotifications, taken by name or as a member):
 *     every reader takes some of its state. One that takes only actions is red (it belongs on
 *     the actions hook), as is a spelling the scan cannot read; and the files of Home and its
 *     list read the whole context nowhere, state or not.
 */
import { parseHTML } from 'linkedom'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BODIES, backgroundSources, subscriptionsOf, timerFiles, withoutComments } from '../helpers/key-draws-scan.ts'

const m = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>() }))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { m.handlers.set(name, fn) } }))
vi.mock('@/api/ws', () => ({ wsClient: { state: 'connected', onEvent() {}, offEvent() {}, onConnectionChange() {}, offConnectionChange() {} } }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/contexts/notifications/quiet', async () => {
  const model = await vi.importActual<typeof import('../../web/src/contexts/notifications/quiet-model')>('@/contexts/notifications/quiet-model')
  return { ...model, useQuietState: () => model.NOT_QUIET, currentQuiet: () => model.NOT_QUIET, onQuietState: () => () => {}, setUserQuiet: () => {} }
})
vi.mock('@/contexts/notifications/system-notice', () => ({ postSystemNotice: () => {} }))
vi.mock('@/stores/permission-request-store', () => ({
  getPermissionRequest: () => undefined, resolvedStatusOf: () => undefined, seedPermissionRequest: () => {},
  settlePermissionRequest: () => {}, usePermissionRequestsVersion: () => 0, wasAnsweredFromToast: () => false,
}))
vi.mock('@/components/approvals/approvals-store', () => ({ useApprovals: () => ({ items: new Map() }), pendingAt: () => [] }))
// The markdown renderer needs a real window when it loads; a notice's words are plain here.
vi.mock('@/utils/markdown', () => ({ stripEntityRefsToText: (s: string) => s, extractFirstRefIds: () => ({}) }))
vi.mock('@/utils/chime', () => ({ armChime: () => {}, playChime: () => {} }))

/** The actions of the notifications (NotificationActions, notification-context.ts): the mounted
 *  test checks the provider hands exactly these. */
const ACTIONS = ['dismissFeed', 'dismissToast', 'markAllRead', 'markLocalRead', 'markReadByKey', 'notify', 'pinToast']
const HOME = BODIES.MainPage.file
const LIST = BODIES.TodoPanel.file
const OWN = 'contexts/notifications/'

/** One read of the whole notification context: where, and what it takes (null: a spelling the scan cannot read). */
interface WholeRead { file: string; hook: string; takes: string[] | null }

/** Every call of a hook that hands the whole context, outside the notifications' own folder. */
function wholeReads(sources: Record<string, string>): WholeRead[] {
  const out: WholeRead[] = []
  for (const [file, text] of Object.entries(sources)) {
    if (file.startsWith(OWN)) continue
    const src = withoutComments(text)
    for (const call of src.matchAll(/\b(useNotifications|useOptionalNotifications)\s*\(\s*\)/g)) {
      const before = src.slice(0, call.index)
      const after = src.slice(call.index + call[0].length)
      const taken = /(?:const|let)\s*\{([^{}]*)\}\s*=\s*$/.exec(before)
      const member = /^\s*\??\.\s*(\w+)/.exec(after)
      let takes: string[] | null = null
      if (taken) {
        const names = taken[1]!.split(',').map((n) => n.trim()).filter(Boolean)
        // `...rest` takes everything: nothing to read off it.
        takes = names.some((n) => n.startsWith('...')) ? null : names.map((n) => n.split(/[:=]/)[0]!.trim())
      } else if (member) takes = [member[1]!]
      out.push({ file, hook: call[1]!, takes })
    }
  }
  return out
}
const unread = (reads: WholeRead[]) => reads.filter((r) => r.takes === null).map((r) => `${r.file}: ${r.hook}() is kept whole: take what is needed from it by name ({ feed, quiet } = ...), so what it reads can be read here`)
const actionsOnly = (reads: WholeRead[]) => reads.filter((r) => r.takes !== null && r.takes.every((n) => ACTIONS.includes(n)))
  .map((r) => `${r.file}: takes only ${r.takes!.join(', ') || 'nothing'} from ${r.hook}(): read ${r.hook === 'useNotifications' ? 'useNotificationActions' : 'useOptionalNotificationActions'}() instead, or every toast and every record of the feed draws this component`)

const sources = backgroundSources()
/** The files that draw Home or its task list: their own, and those of the hooks their bodies call (key-draws-scan.ts). */
const HOME_FILES = new Set(timerFiles(sources))
/** The whole reads of `given` that are in those files. */
const homeReads = (given: Record<string, string>) => wholeReads(given).filter((r) => HOME_FILES.has(r.file))
  .map((r) => `${r.file}: reads the whole notification context (${r.hook}), so every toast shown or taken down draws Home or its task list, between two keys when he types. Read useNotificationActions() for what it does; what it shows of the notifications belongs in a component of its own`)
/**
 * The notification hooks one component reaches: those its own file names, and those the files of
 * the hooks its body calls name. `of`: the notifications' module, so only its hooks count.
 */
function hooksRead(name: 'MainPage' | 'TodoPanel', of: Record<string, unknown>): string[] {
  const at = BODIES[name]
  const called = subscriptionsOf(at.file, at.opens, sources[at.file]).hooks.filter((h) => /^use[A-Z]\w*$/.test(h))
  const defines = new RegExp(`\\bexport\\s+(?:function|const)\\s+(?:${called.join('|')})\\b`)
  const files = [at.file, ...Object.keys(sources).filter((file) => HOME_FILES.has(file) && file !== at.file && defines.test(sources[file]!))]
  const names = new Set<string>()
  for (const file of files) {
    if (file.startsWith(OWN)) continue
    for (const call of withoutComments(sources[file] ?? '').matchAll(/\b(use(?:Optional)?Notification\w*)\s*\(/g)) if (typeof of[call[1]!] === 'function') names.add(call[1]!)
  }
  return [...names].sort()
}

// The document, React and the notifications load while the file is collected, not in a beforeAll:
// on a loaded host a cold import of the provider's module graph can outrun a hook's limit, and no
// import here is a step under test (tests/web/before-all-cold-import-ratchet.test.ts). The
// document comes first, as it does on a page.
const g = globalThis as unknown as Record<string, unknown>
const kept = { fetch: g.fetch, window: g.window, document: g.document }
const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
g.window = dom.window
g.document = dom.document
g.IS_REACT_ACT_ENVIRONMENT = true
const React = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const notifications = await import('../../web/src/contexts/notifications') as unknown as Record<string, unknown>

describe('mounted: a toast and a feed record draw MainPage and TodoPanel 0 times each', () => {
  type Whole = import('../../web/src/contexts/notifications/NotificationProvider').NotificationContextValue
  // MainPage and TodoPanel: the names the app's own draw counts use (utils/render-count.ts), and
  // its `[budget]` lines.
  const draws = { MainPage: 0, TodoPanel: 0, toaster: 0, hands: 0 }
  const both = (since: typeof draws) => ({ MainPage: draws.MainPage - since.MainPage, TodoPanel: draws.TodoPanel - since.TodoPanel })
  let whole: Whole
  let hands: Record<string, unknown> | null = null
  const read: Record<'MainPage' | 'TodoPanel', string[]> = { MainPage: [], TodoPanel: [] }
  const said = () => `MainPage reads ${read.MainPage.join(', ')}; TodoPanel reads ${read.TodoPanel.join(', ')}`
  let act: (fn: () => void | Promise<void>) => Promise<void>
  let unmount: () => Promise<void>

  beforeAll(async () => {
    g.fetch = async () => ({ ok: true, status: 200, json: async () => ({ feed: [], unreadCount: 0 }) })
    const { createElement, memo } = React
    // What each reads of the notifications, and nothing else: a memo with no props, so only what
    // its hooks read can draw it again.
    const standIn = (name: 'MainPage' | 'TodoPanel') => {
      read[name] = hooksRead(name, notifications)
      return memo(function StandIn() {
        draws[name]++
        for (const hook of read[name]) (notifications[hook] as () => unknown)()
        return null
      })
    }
    const MainPage = standIn('MainPage')
    const TodoPanel = standIn('TodoPanel')
    // The toaster's side: a reader of the whole context, which every toast must draw.
    function Toaster() {
      draws.toaster++
      whole = (notifications.useNotifications as () => Whole)()
      return null
    }
    const Hands = memo(function Hands() {
      draws.hands++
      hands = typeof notifications.useNotificationActions === 'function' ? (notifications.useNotificationActions as () => Record<string, unknown>)() : null
      return null
    })
    const Provider = notifications.NotificationProvider as (props: { children?: unknown }) => unknown
    const host = dom.document.createElement('div')
    dom.document.body.appendChild(host)
    const root = createRoot(host as unknown as Element)
    act = (fn) => React.act(async () => { await fn() })
    unmount = () => act(() => { root.unmount() })
    await act(() => { root.render(createElement(Provider as never, null, createElement(MainPage), createElement(TodoPanel), createElement(Toaster), createElement(Hands))) })
    // The first read of the feed is answered.
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
  })
  afterAll(async () => {
    await unmount?.()
    g.fetch = kept.fetch
    g.window = kept.window
    g.document = kept.document
  })

  /** How long the toasts made here stay (a sort hint's own time is 3 s, types.ts TOAST_DURATION_MS). */
  const STAYS_MS = 30
  const sort = (key: string) => ({ kind: 'sort' as const, toastReason: 'out-of-sight' as const, severity: 'info' as const, title: 'Sort', body: 'By priority', persistent: false, dedupKey: key, durationMs: STAYS_MS })
  /** Until the provider's own timer has taken the toast down. */
  const untilGone = async () => { for (let i = 0; i < 500 && whole.toasts.length; i++) await act(() => new Promise<void>((r) => setTimeout(r, 10))) }

  it('each stand-in reads what the source of its component names', () => {
    expect(read.MainPage.length, 'MainPage reaches the notifications through some hook').toBeGreaterThan(0)
    expect(read.TodoPanel.length, 'TodoPanel reaches the notifications through some hook').toBeGreaterThan(0)
    expect(whole.toasts).toEqual([])
  })

  it('a toast shown and taken down when its time is up: MainPage and TodoPanel draw 0 times each', async () => {
    const before = { ...draws }
    await act(() => { whole.notify(sort('shown-and-gone')) })
    expect(whole.toasts.map((t) => t.dedupKey), 'the toast is on show').toEqual(['shown-and-gone'])
    expect(draws.toaster - before.toaster, 'a reader of the whole context drew for it').toBeGreaterThan(0)
    const shown = draws.toaster
    await untilGone()
    expect(whole.toasts, 'the toast is gone: its time was up').toEqual([])
    expect(draws.toaster - shown, 'and drew again as it went').toBeGreaterThan(0)
    expect(both(before), `draws for one toast shown and taken down (${said()})`).toEqual({ MainPage: 0, TodoPanel: 0 })
  })

  it('a toast taken down by hand, and a record that goes to the feed alone: 0 times as well', async () => {
    const before = { ...draws }
    await act(() => { whole.notify({ ...sort('by-hand'), id: 'by-hand' }) })
    await act(() => { whole.dismissToast('by-hand') })
    expect(whole.toasts).toEqual([])
    // A cron's notice never toasts: it is a record of the feed and a count on the bell.
    await act(() => { whole.notify({ kind: 'cron', toastReason: 'out-of-sight', severity: 'info', title: 'Nightly run', dedupKey: 'cron:nightly' }) })
    expect(whole.feed.map((f) => f.dedupKey)).toContain('cron:nightly')
    expect(whole.unreadCount).toBeGreaterThan(0)
    await act(() => { whole.markAllRead() })
    expect(whole.unreadCount).toBe(0)
    expect(draws.toaster - before.toaster).toBeGreaterThan(0)
    expect(both(before), `draws for a toast taken down by hand and a feed record (${said()})`).toEqual({ MainPage: 0, TodoPanel: 0 })
  })

  it('the actions are one object for the provider\'s whole life, and the whole context hands the same functions', async () => {
    expect(hands, 'useNotificationActions is there').not.toBeNull()
    const first = hands!
    const drawn = draws.hands
    expect(Object.keys(first).sort()).toEqual(ACTIONS)
    await act(() => { whole.notify(sort('again')) })
    await untilGone()
    await act(() => { whole.notify({ kind: 'cron', toastReason: 'out-of-sight', severity: 'info', title: 'Weekly run', dedupKey: 'cron:weekly' }) })
    await act(() => { whole.dismissFeed(['cron:weekly']) })
    expect(hands, 'the same object after a toast and a feed record came and went').toBe(first)
    expect(draws.hands - drawn, 'its reader never drew again').toBe(0)
    for (const name of ACTIONS) expect((whole as unknown as Record<string, unknown>)[name], name).toBe(first[name])
  })
})

describe('the class: who reads the whole notification context', () => {
  const reads = wholeReads(sources)

  it('the scan reads the readers there are', () => {
    const toaster = reads.find((r) => r.file === 'components/common/NotificationToaster.tsx')
    expect(toaster?.takes, 'the toaster takes the toast stack').toContain('toasts')
    expect(reads.find((r) => r.file === 'components/common/FoundHostPrompts.tsx')?.takes, 'a member read: useOptionalNotifications()?.feed').toEqual(['feed'])
    expect(reads.length).toBeGreaterThanOrEqual(8)
    expect(unread(reads)).toEqual([])
  })

  it('every reader of the whole context takes some of its state: one that takes only actions is red', () => {
    expect(actionsOnly(reads)).toEqual([])
  })

  it('a new reader that takes only actions is red in each spelling, and one that takes state is not', () => {
    const FILE = 'components/common/NewThing.tsx'
    const red = (body: string) => actionsOnly(wholeReads({ [FILE]: `export function NewThing() {\n${body}\n  return null;\n}\n` }))
    expect(red('  const { notify } = useNotifications();')).toHaveLength(1)
    expect(red('  const { notify, dismissToast: drop } = useNotifications();')).toHaveLength(1)
    expect(red('  const {\n    notify,\n    pinToast,\n  } = useNotifications();')).toHaveLength(1)
    expect(red('  const notify = useOptionalNotifications()?.notify;')).toHaveLength(1)
    expect(red('  const mark = useNotifications().markLocalRead;')).toHaveLength(1)
    expect(red('  const { notify, quiet } = useNotifications();')).toEqual([])
    expect(red('  const feed = useOptionalNotifications()?.feed;')).toEqual([])
    expect(red('  // const { notify } = useNotifications();\n  const { notify } = useNotificationActions();')).toEqual([])
    // Kept whole, or spread: the scan cannot say what it reads, and says so.
    const kept = (body: string) => unread(wholeReads({ [FILE]: `export function NewThing() {\n${body}\n  return null;\n}\n` }))
    expect(kept('  const all = useNotifications();')).toHaveLength(1)
    expect(kept('  const { notify, ...rest } = useNotifications();')).toHaveLength(1)
    expect(kept('  const { feed } = useNotifications();')).toEqual([])
  })

  it('the files of Home, of its task list and of the hooks their bodies call read the whole context nowhere', () => {
    expect([...HOME_FILES]).toEqual(expect.arrayContaining([HOME, LIST, 'components/tasks/useHomeFilters.ts', 'hooks/useNavigationPreference.ts']))
    expect(homeReads(sources)).toEqual([])
  })

  it('Home, its list, or a hook either calls, going back to the whole context is red, state taken or not', () => {
    const back = (file: string, from: string | RegExp, to: string) => {
      const text = sources[file]!
      const next = text.replace(from, to)
      expect(next, `${file}: the line this test rewrites is there`).not.toBe(text)
      return homeReads({ [file]: next })
    }
    expect(back(HOME, /= useNotificationActions\(\);/, '= useNotifications();')).toHaveLength(1)
    expect(back(LIST, /= useNotificationActions\(\);/, '= useNotifications();')).toHaveLength(1)
    // A hook the list's body calls, reading state: the list would draw for every toast all the same.
    expect(back('components/tasks/useHomeFilters.ts', /const \{ notify, dismissToast, pinToast \} = useNotificationActions\(\);/, 'const { notify, dismissToast, pinToast, toasts } = useNotifications();')).toHaveLength(1)
    expect(back('hooks/useNavigationPreference.ts', /= useNotificationActions\(\);/, '= useNotifications();')).toHaveLength(1)
  })
})
