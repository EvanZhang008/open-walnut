/**
 * Ratchet: every reader of the router location is listed, with where it lives (2026-12-09).
 *
 * The home page stays mounted behind every other route, and under it the router location is held
 * while Home is away (web/src/contexts/HeldRouteLocation.tsx): its useNavigate()/useLocation()
 * readers draw nothing for a move elsewhere (before: the task list, every chat panel and every
 * message row drew again for each move; the user, "from home to org itake liek 5s"). A reader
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
