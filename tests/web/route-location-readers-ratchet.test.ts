/**
 * Ratchet: every reader of the router location is listed, with where it lives (2026-12-09).
 *
 * The home page stays mounted behind every other route, and under it the router location is held
 * while Home is away (web/src/contexts/HeldRouteLocation.tsx), so a reader there reads the
 * address Home last showed (the user, "from home to org itake liek 5s"). It does not keep a
 * reader below a memo from drawing for a move: React 19 schedules it anyway (useStableNavigate.ts),
 * so the chat history takes no value from the router at all (the last test), and a chat panel's
 * body reads none either (tests/web/session-panel-draws.test.ts). A reader
 * under Home that asks the pathname whether Home is still on show gets the held "/" and never
 * hears it left: it must read RouteShownContext instead (useFullscreen's route exit, useSheetPlace,
 * HomeCompanionPanel do). A component that only needs its page reads the pathname as a string
 * (contexts/RoutePathname.tsx), which a search word does not change.
 *
 * Fails when a file starts or stops calling useLocation, useSearchParams, useNavigationType or
 * useMatch, or reading the location's context by hand (`use(UNSAFE_LocationContext)`,
 * `useContext(UNSAFE_LocationContext)`): check where the new reader mounts, then list it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { reached } from './web-import-graph'

const WEB = path.resolve('web/src')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(tsx?)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(path.relative(WEB, p).split(path.sep).join('/'))
  }
  return out
}

// The four hooks, the context they read taken by hand (`use`, `useContext`), and any of the five
// imported under another name (`UNSAFE_LocationContext as Where`): the name it is then read by is
// not one this test knows.
const READER = /\buse(Location|SearchParams|NavigationType|Match)\(|\buse(Context)?\(\s*UNSAFE_LocationContext\s*\)|\b(useLocation|useSearchParams|useNavigationType|useMatch|UNSAFE_LocationContext)\s+as\s+\w/
const reads = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf-8').split('\n')
  .some((line) => { const t = line.trim(); return !t.startsWith('*') && !t.startsWith('//') && !t.startsWith('/*') && READER.test(t) })

/** Every reader, and why it may read the live location. */
const READERS: Record<string, string> = {
  'App.tsx': 'the shell, above Home: decides RouteShownContext',
  'main.tsx': 'the router root',
  'contexts/RoutePathname.tsx': 'right under each router: gives its pathname as a string to whoever needs only the page',
  'contexts/HeldRouteLocation.tsx': 'Home\'s own wrapper: reads the live location to hold it, and gives what is under Home the held one',
  'hooks/useFullscreen.tsx': 'on a branch (`use`), in a sheet that asks for its page with no pathname provider above it (a test\'s bare router): tests/web/session-panel-readers.test.ts holds the count',
  'hooks/useSearchParamsNow.ts': 'route pages only (Org, Memory, Calendar, Apps, popout notes)',
  'components/layout/AppShell.tsx': 'the shell, above Home',
  'focus-spaces/useFocusAppPlace.ts': 'in the shell (App, PopoutShell), above Home: keeps where each page was left, per focus space',
  'components/layout/Sidebar.tsx': 'the shell, above Home',
  'components/layout/PageSideBar.tsx': 'beside other pages, not under Home',
  'components/notes/GlobalNotesPopup.tsx': 'the Scratchpad sheet, in AppShell (ScratchpadHost), not under Home',
  'components/sessions/AppTaskbar.tsx': 'the shell, above Home',
  'components/common/useNotificationLetters.ts': 'the shell, above Home',
  'keyboard/KeyboardCommandsHost.tsx': 'the shell, above Home',
  'apps/mail/MailApp.tsx': 'the Mail page: asks once, as it mounts, whether a move between focus spaces opened it',
  'components/org/OrgRouterFromMail.tsx': 'the Org page',
  'components/settings/SettingsSection.tsx': 'the Settings page',
  'components/settings/sections/ProvidersSection.tsx': 'the Settings page',
  'components/settings/sections/useHostRowLanding.ts': 'the Settings page',
  'pages/NotesPage.tsx': 'the Notes page',
  'pages/SettingsPage.tsx': 'the Settings page',
  'apps/AppHostPage.tsx': 'an App page',
  'popout/PopoutAppView.tsx': 'a popout window',
  'popout/PopoutFileView.tsx': 'a popout window',
  'popout/PopoutRoot.tsx': 'a popout window',
  'popout/PopoutShell.tsx': 'a popout window',
  'popout/PopoutTask.tsx': 'a popout window',
}

describe('router location readers', () => {
  it('a reader is known by the hook it calls, the context it reads, or either imported under another name', () => {
    for (const line of [
      'const location = useLocation()', 'const [params] = useSearchParams()', 'const at = use(UNSAFE_LocationContext).location.pathname', 'const live = useContext(UNSAFE_LocationContext)',
      'import { UNSAFE_LocationContext as Where } from \'react-router-dom\'', 'import { useLocation as useWhere, useNavigate } from \'react-router-dom\'',
    ]) expect(READER.test(line), line).toBe(true)
    for (const line of ['import { UNSAFE_NavigationContext, type Location } from \'react-router-dom\'', 'const navigate = useStableNavigate()', 'const page = use(RoutePathnameContext)']) {
      expect(READER.test(line), line).toBe(false)
    }
  })

  it('are all listed with where they mount', () => {
    const found = walk(WEB).filter(reads).sort()
    expect(found, 'a new reader: if it mounts under Home (MainPage), it must not ask the pathname whether Home is on show (RouteShownContext says); then list it here').toEqual(Object.keys(READERS).sort())
  })
})

/** A file that takes a value from the router (its hooks, `<Link>`, `<Navigate>`, its contexts):
 *  under Home every one of them may read the location, whatever name it is imported by. */
const ROUTER_VALUE = /import\s+(?!type\b)[^;]*?from\s+['"]react-router(?:-dom)?['"]/
const importsRouter = (rel: string) => ROUTER_VALUE.test(fs.readFileSync(path.join(WEB, rel), 'utf-8'))
/** Files under the chat history that take a value from the router, and why each may. */
const CHAT_HISTORY_ROUTER: Record<string, string> = {
  'hooks/useStableNavigate.ts': 'reads only the router\'s navigator, one value for the app\'s life',
  'hooks/useFullscreen.tsx': 'the sheets of a chat (WorkflowProgress, SideQuestionDrawer) and every panel: the location is read only by a sheet that asks for its page with no pathname provider above it (a test\'s bare router)',
  'contexts/RoutePathname.tsx': 'the pathname provider itself, mounted right under the router, above every page',
}
/** The panel a Walnut subagent's chat opens in (BackgroundTasksPanel, lazily): the walk stops there. */
const CHAT_HISTORY_STOP = new Set(['components/sessions/SessionPanel.tsx'])

describe('the chat history reads no router location', () => {
  it('nothing it imports, at any depth, reads it (useStableNavigate and StableLink instead)', () => {
    // React 19 draws every reader of a context whose provider changed above it, past Home's held
    // location (HeldRouteLocation.tsx): each useNavigate() under the chat history ran it again, all
    // 761 hooks, and every message row of each open chat, on every switch to and from Home
    // (2026-12-11; web/src/hooks/useStableNavigate.ts).
    const found = reached('components/sessions/SessionChatHistory.tsx', CHAT_HISTORY_STOP).filter(importsRouter).sort()
    expect(found, 'takes a value from the router under the chat history: use useStableNavigate or StableLink').toEqual(Object.keys(CHAT_HISTORY_ROUTER).sort())
  })
})

/** The task panel and the pieces every row and project of it keeps mounted (the files, not what
 *  they open: the router readers under a menu and the detail pane mount only while it is open; a
 *  header keeps its menu's hooks mounted, and they read no router). Not the phone's search layer:
 *  on a phone layout TodoSearchBar keeps PhoneSearchLayer mounted, open or not, and it calls
 *  useNavigate() before it returns nothing while closed; on a wide layout it is not mounted. */
const TASK_PANEL_PIECES = [
  'components/tasks/TodoPanel.tsx', 'components/tasks/TodoSearchBar.tsx', 'components/tasks/StatusSections.tsx',
  'components/tasks/LeaderPill.tsx', 'components/tasks/SubtaskPill.tsx', 'components/tasks/PrPill.tsx', 'components/tasks/WatchToggle.tsx',
]

describe('the task panel reads no router location', () => {
  it('neither it nor a piece of its rows takes a value from the router (useStableNavigate instead)', () => {
    // React 19 runs every reader of a context whose provider changed above it, past Home's held
    // location (HeldRouteLocation.tsx): the panel's useNavigate() ran its body, 600-odd hooks, on
    // every move of the URL, each ?node= pick on /org among them, behind the Org page (2026-12-20,
    // tests/e2e/browser/todo-panel-draws.spec.ts).
    expect(TASK_PANEL_PIECES.filter(importsRouter), 'takes a value from the router in the task panel: use useStableNavigate or StableLink').toEqual([])
  })
})
