/**
 * What a chat panel's body may not read, by its source (2026-12-17).
 *
 * tests/web/session-panel-draws.test.ts mounts real panels and counts their draws; this is the
 * same rule read from the source, in a second: the values that are new for reasons no single
 * panel shows, each of which ran the body of every open chat on the user's page.
 *  - the home page's shown flag (RouteShownContext): a hook the body calls reads the page's
 *    signal and watches it (isShown, whileShown), or reads the flag on a branch only (`use`),
 *    where the panel does show something else for it;
 *  - the router's location: the body moves through useStableNavigate and takes its page from
 *    the pathname string (hooks/useFullscreen.tsx useSheetPlace);
 *  - the notifications' and the focus bar's whole values: the body takes the actions alone, and
 *    its own task's pin (useNotificationActions, useTaskPinTier).
 *
 * And what a panel mounts under its body, in every file it reaches (its components as its hooks):
 * each read of the shown flag, the pathname or the location is listed with its count, and each
 * file that takes a value from the router with what it takes (the last test), since a part that
 * calls useNavigate() draws on every move of the URL.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { reached } from './web-import-graph'

const WEB = path.resolve('web/src')
const PANEL = 'components/sessions/SessionPanel.tsx'
const read = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf8')
/** The code alone: no block comment, no line comment. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/**
 * Every file a chat panel reaches by its imports, the lazy ones too: its hooks, and every
 * component it can mount, at any depth (a panel holds a board, a notes editor, a file view, so
 * this is most of the app).
 */
const files = reached(PANEL)

/** How many reads of a context a file makes: `use(X)`, `useContext(X)`, `<X.Consumer>`. */
function readers(context: string): Record<string, number> {
  const read = new RegExp(`\\buse(?:Context)?\\(\\s*${context}\\s*\\)|<${context}\\.Consumer\\b`, 'g')
  const out: Record<string, number> = {}
  for (const f of files) {
    const n = code(readFile(f)).match(read)?.length ?? 0
    if (n) out[f] = n
  }
  return out
}
const texts = new Map<string, string>()
const readFile = (rel: string) => texts.get(rel) ?? texts.set(rel, read(rel)).get(rel)!
const counts = (of: Record<string, { reads: number }>) => Object.fromEntries(Object.entries(of).map(([k, v]) => [k, v.reads]))

/**
 * Every read of the home page's shown flag in a file a chat panel reaches, with how many the file
 * makes. The flag is new each time Home goes away or comes back, and React draws every reader of
 * it: one in a panel's body, or in a part of every panel, draws in every open chat for a click on
 * the rail. A new read, or one more in a file listed, fails here until it is said where it
 * mounts; tests/web/session-panel-draws.test.ts then holds what does draw under a panel that is
 * no part of the click (helpers/panel-actions.ts HOME_FLIP_RUNS).
 */
const SHOWN_FLAG: Record<string, { reads: number; why: string }> = {
  'components/chat/ComposerControlsBar.tsx': { reads: 1, why: 'the composer\'s controls row, in every panel: it measures itself again when its page returns. The one part of a panel that draws for Home going away or coming back' },
  'components/common/corner-stack.tsx': { reads: 1, why: 'a notice in the corner of the window (a toast, an approval): raised inside a page that is away, it waits there. Mounts with a notice, not with a panel' },
  'components/notes/NotesBubbleMenu.tsx': { reads: 1, why: 'the notes editor\'s selection menu: mounts in a note that is open, not in a chat at rest' },
  'hooks/useFullscreen.tsx': { reads: 2, why: 'on a branch each (`use`): a sheet that is full screen and keeps across routes (it goes away with its page), and one that asks for its page (useSheetPage)' },
  'hooks/usePhoneOverlayHistory.ts': { reads: 1, why: 'on a branch (`use`): a layer that is open on a phone leaves the top bar while its page is away' },
}

/** The same for the router's pathname as a string (contexts/RoutePathname.tsx): new on every move to another page. */
const PATHNAME: Record<string, { reads: number; why: string }> = {
  'hooks/useFullscreen.tsx': { reads: 1, why: 'on a branch (`use`): a sheet that asks for its page and is not under Home' },
}

/** The same for the router's location itself: new on every move of the URL. */
const LOCATION: Record<string, { reads: number; why: string }> = {
  'hooks/useFullscreen.tsx': { reads: 1, why: 'on the same branch, only where no pathname provider is above (a test\'s bare router)' },
}

describe('the chat panel\'s body', () => {
  it('the walk reaches the hooks and the parts it is about', () => {
    expect(files.length).toBeGreaterThan(600)
    for (const f of ['hooks/useFullscreen.tsx', 'hooks/useSessionServers.ts', 'components/sessions/SessionSupervisionBar.tsx', 'hooks/usePhoneOverlayHistory.ts', 'hooks/useSessionHistory.ts', 'hooks/useShownReadLane.ts',
      'components/sessions/SessionChatHistory.tsx', 'components/chat/ComposerControlsBar.tsx', 'components/sessions/EditableSessionTitle.tsx', 'components/sessions/SessionMessage.tsx']) {
      expect(files, f).toContain(f)
    }
  })

  it('reads the home page\'s shown flag, the pathname and the router\'s location only where listed, as often as listed', () => {
    const hint = 'a file a chat panel reaches reads a value that is new for a click on the rail (or reads it once more): if it runs in a panel\'s body or in a part of every panel, watch the page\'s signal instead (RouteShownSignalContext: isShown, whileShown) or read it on a branch (`use`); then list it with where it mounts'
    expect(readers('RouteShownContext'), `the shown flag: ${hint}`).toEqual(counts(SHOWN_FLAG))
    expect(readers('RoutePathnameContext'), `the pathname: ${hint}`).toEqual(counts(PATHNAME))
    expect(readers('UNSAFE_LocationContext'), `the location: ${hint}`).toEqual(counts(LOCATION))
    // On a branch: each read follows a condition on its own line (`&& use(`, `? use(`, or after an early return).
    const hook = code(read('hooks/useFullscreen.tsx'))
    expect(hook).toMatch(/const away = isFullscreen && keepAcrossRoutes && use\(RouteShownContext\) === false;/)
    expect(hook).toMatch(/if \(!wanted\) return null;\s*if \(inHomePage && use\(RouteShownContext\) === false\) return AWAY_PAGE;/)
    expect(hook).toMatch(/use\(RoutePathnameContext\) \?\? use\(UNSAFE_LocationContext\)\.location\.pathname/)
    expect(code(read('hooks/usePhoneOverlayHistory.ts'))).toMatch(/const active = o\.open && phone && parentOpen && use\(RouteShownContext\) !== false;/)
  })

  it('takes nothing from the router itself, and neither the notifications nor the focus bar whole', () => {
    const panel = code(read(PANEL))
    expect(panel, 'a value from the router: the location it reads is new on every move of the URL').not.toMatch(/import\s+(?!type\b)[^;]*?from\s+['"]react-router(?:-dom)?['"]/)
    expect(panel).toMatch(/const navigate = useStableNavigate\(\);/)
    expect(panel, 'the whole notifications value: new on every toast').not.toMatch(/\buseNotifications\(/)
    expect(panel, 'the whole focus bar value: new on every pin').not.toMatch(/\buseFocusBarContext(?:Safe)?\(/)
    expect(panel).toMatch(/useTaskPinTier\(session\?\.taskId\)/)
  })

  it('a kept view is read by its own id: one panel\'s view is not another\'s change', () => {
    const memory = code(read('utils/view-memory.ts'))
    expect(memory).toMatch(/\(\) => \(id === null \? snapshotOf\(key, null\) : ownSnapshotOf\(key, id\)\)/)
  })
})

/**
 * Files a chat panel reaches (the chat history aside: route-location-readers-ratchet.test.ts holds
 * it) that take a value from the router, each with what it takes and how often. The first four
 * read no location on a draw of a panel. The rest mount when asked for (a dialog, a menu, a
 * drawer, a draft panel) as far as the draw tests show: tests/web/session-panel-draws.test.ts
 * finds a panel at rest, and one with its Files view open, drawing nothing for a move of the URL.
 * They are listed, not each cleared by reading, so what each takes is held too: one more router
 * hook in a file listed fails as a new file does.
 *
 * 2026-12-18: the trigger pill and the plugin slots of every panel's header, the Files view, the
 * file view, the Board pane, an inbox letter, an error's settings link, the approval prompt and
 * the plugin app pane each called useNavigate(), which reads the location: every part of them on
 * screen ran again on every move of the URL. They take useStableNavigate now, and the two that
 * may be handed a relative path (a plugin's slot, a letter's action) useRouteNavigate.
 */
const PANEL_ROUTER: Record<string, string> = {
  'contexts/RoutePathname.tsx': 'useLocation 1',
  'hooks/useFullscreen.tsx': 'UNSAFE_LocationContext 1',
  'hooks/useStableNavigate.ts': 'UNSAFE_NavigationContext 1',
  'hooks/useRouteNavigate.tsx': 'useResolvedPath 1',
  'components/chat/AskObjectDrawer.tsx': 'useNavigate 1',
  'components/org/AgentMemoryPanel.tsx': 'useNavigate 1',
  'components/sessions/HostGateErrorBar.tsx': 'useNavigate 1',
  'components/sessions/LockedEngineNote.tsx': 'useInRouterContext 1, useNavigate 1',
  'components/sessions/ModelPicker.tsx': 'useInRouterContext 1, useNavigate 1',
  'components/sessions/SessionPathSelector.tsx': 'useNavigate 1',
  'components/settings/SettingsSection.tsx': 'useInRouterContext 1, useLocation 1',
  'components/tasks/TaskFieldEditor.tsx': 'useNavigate 1',
  'components/tasks/TaskStatusControl.tsx': 'useNavigate 1',
  'components/topics/topic-entry.tsx': 'useNavigate 1',
  'plugins/LinkCaptureHost.tsx': 'useNavigate 1',
}

const ROUTER_IMPORT = /import\s+(?!type\b)[^;]*?from\s+['"]react-router(?:-dom)?['"]/g
/** A use of the router in a file's code: a hook called, a component drawn, one of its contexts named. */
const ROUTER_USE = /\b(use(?:Navigate|Location|SearchParams|NavigationType|Match|Params|Href|ResolvedPath|InRouterContext|Outlet|OutletContext|Routes|LinkClickHandler|Blocker))\(|<(Link|NavLink|Navigate|Routes|Route|Outlet|MemoryRouter|BrowserRouter)\b|\b(UNSAFE_\w+Context)\b/g

/** What a file takes from the router, as `name count` in name order. */
function routerUses(rel: string): string {
  const uses: Record<string, number> = {}
  for (const m of code(read(rel)).replace(ROUTER_IMPORT, '').matchAll(ROUTER_USE)) {
    const name = m[1] ?? (m[2] ? `<${m[2]}>` : m[3]!)
    uses[name] = (uses[name] ?? 0) + 1
  }
  return Object.entries(uses).sort().map(([k, n]) => `${k} ${n}`).join(', ')
}

describe('what a chat panel mounts', () => {
  it('takes a value from the router only in the files listed, and each no more than listed', () => {
    const found = reached(PANEL, new Set(['components/sessions/SessionChatHistory.tsx'])).filter((f) => code(read(f)).match(ROUTER_IMPORT)).sort()
    expect(Object.fromEntries(found.map((f) => [f, routerUses(f)])), 'a file a chat panel reaches takes a value from the router (or one more): a part of the panel that is on screen at rest must use useStableNavigate, or useRouteNavigate for a path that may be relative (useNavigate, useLocation and <Link> read the location, new on every move of the URL); if it mounts only when asked for, list it with what it takes')
      .toEqual(Object.fromEntries(Object.entries(PANEL_ROUTER).sort()))
  })
})
