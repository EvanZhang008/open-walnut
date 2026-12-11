/**
 * Ratchet: every reader of the router location is listed, with where it lives (2026-12-09).
 *
 * The home page stays mounted behind every other route, and under it the router location is held
 * while Home is away (web/src/contexts/HeldRouteLocation.tsx), so a reader there reads the
 * address Home last showed (the user, "from home to org itake liek 5s"). It does not keep a
 * reader below a memo from drawing for a move: React 19 schedules it anyway (useStableNavigate.ts),
 * so the chat history takes no value from the router at all (the last test). A reader
 * under Home that asks the pathname whether Home is still on show gets the held "/" and never
 * hears it left: it must read RouteShownContext instead (useFullscreen's route exit, useSheetPlace,
 * HomeCompanionPanel do).
 *
 * Fails when a file starts or stops calling useLocation, useSearchParams, useNavigationType or
 * useMatch: check where the new reader mounts, then list it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve('web/src')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(tsx?)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(path.relative(WEB, p).split(path.sep).join('/'))
  }
  return out
}

const READER = /\buse(Location|SearchParams|NavigationType|Match)\(/
const reads = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf-8').split('\n')
  .some((line) => { const t = line.trim(); return !t.startsWith('*') && !t.startsWith('//') && !t.startsWith('/*') && READER.test(t) })

/** Every reader, and why it may read the live location. */
const READERS: Record<string, string> = {
  'App.tsx': 'the shell, above Home: decides RouteShownContext',
  'main.tsx': 'the router root',
  'hooks/useFullscreen.tsx': 'under Home: leaving is read from RouteShownContext, the place is "<away>" while hidden',
  'hooks/useSearchParamsNow.ts': 'route pages only (Org, Memory, Calendar, Apps, popout notes)',
  'components/layout/AppShell.tsx': 'the shell, above Home',
  'components/layout/Sidebar.tsx': 'the shell, above Home',
  'components/layout/PageSideBar.tsx': 'beside other pages, not under Home',
  'components/notes/GlobalNotesPopup.tsx': 'the Scratchpad sheet, in AppShell (ScratchpadHost), not under Home',
  'components/sessions/AppTaskbar.tsx': 'the shell, above Home',
  'components/common/useNotificationLetters.ts': 'the shell, above Home',
  'keyboard/KeyboardCommandsHost.tsx': 'the shell, above Home',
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
  it('are all listed with where they mount', () => {
    const found = walk(WEB).filter(reads).sort()
    expect(found, 'a new reader: if it mounts under Home (MainPage), it must not ask the pathname whether Home is on show (RouteShownContext says); then list it here').toEqual(Object.keys(READERS).sort())
  })
})

/** A file that takes a value from the router (its hooks, `<Link>`, `<Navigate>`, its contexts):
 *  under Home every one of them may read the location, whatever name it is imported by. */
const ROUTER_VALUE = /import\s+(?!type\b)[^;]*?from\s+['"]react-router(?:-dom)?['"]/
const importsRouter = (rel: string) => ROUTER_VALUE.test(fs.readFileSync(path.join(WEB, rel), 'utf-8'))
// `import type` is left out: it is erased when the page is built, so the file it names is never loaded by it.
const IMPORT = /(?:(?:import|export)\s(?!type\s)[^'"]*?from\s+|import\(\s*)['"]([^'"]+)['"]/g
function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)) : null
  if (base === null) return null
  for (const c of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) if (fs.existsSync(path.join(WEB, c))) return c
  return null
}
/** Every file under web/src a file reaches by its imports (static and lazy), at any depth, itself
 *  included; the walk goes no further into the files `stop` names. */
function reached(start: string, stop: ReadonlySet<string>): string[] {
  const seen = new Set<string>()
  const todo = [start]
  while (todo.length) {
    const rel = todo.pop()!
    if (seen.has(rel)) continue
    seen.add(rel)
    if (stop.has(rel)) continue
    for (const m of fs.readFileSync(path.join(WEB, rel), 'utf-8').matchAll(IMPORT)) {
      const next = resolveImport(rel, m[1]!)
      if (next && !seen.has(next)) todo.push(next)
    }
  }
  return [...seen]
}

/** Files under the chat history that take a value from the router, and why each may. */
const CHAT_HISTORY_ROUTER: Record<string, string> = {
  'hooks/useStableNavigate.ts': 'reads only the router\'s navigator, one value for the app\'s life',
  'hooks/useFullscreen.tsx': 'the sheets of a chat (WorkflowProgress, SideQuestionDrawer) and every panel: Home\'s held pathname is to be read without the router\'s context with the rest of MainPage',
  'components/sessions/SessionPanel.tsx': 'the panel a Walnut subagent\'s chat opens in (BackgroundTasksPanel, lazily): its readers move with the rest of MainPage, and the walk stops there',
}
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
