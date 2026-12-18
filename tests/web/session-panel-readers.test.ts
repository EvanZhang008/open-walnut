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
 * And what a panel mounts under its body: the files it reaches that take a value from the router
 * are listed (the last test), since a part that calls useNavigate() draws on every move of the URL.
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

const resolve = (from: string, spec: string): string | null => {
  const base = spec.startsWith('@/') ? path.join(WEB, spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null
  if (!base) return null
  for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext
  }
  return null
}

/** The panel and every file it takes a hook from, at any depth (a hook runs in its caller's render). */
function hookFiles(): string[] {
  const start = path.join(WEB, PANEL)
  const seen = new Set([start])
  const queue = [start]
  while (queue.length) {
    const file = queue.shift()!
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g)) {
      const names = m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!)
      if (!names.some((n) => /^use[A-Z]/.test(n))) continue
      const next = resolve(file, m[2]!)
      if (next && !seen.has(next)) { seen.add(next); queue.push(next) }
    }
  }
  return [...seen].map((f) => path.relative(WEB, f).split(path.sep).join('/'))
}

/**
 * Files a panel's hooks come from that read the shown flag itself, and where: on a branch only
 * (`use`), so a panel that does not take the branch is no reader of it.
 */
const FLAG_ON_A_BRANCH: Record<string, string> = {
  'hooks/useFullscreen.tsx': 'a sheet that is full screen and keeps across routes (it goes away with its page), or one that reads its page at all (useSheetPage)',
  'hooks/usePhoneOverlayHistory.ts': 'a layer that is open on a phone: it leaves the top bar while its page is away',
}
/** Files of the walk that hold a component of their own beside the hook the panel takes: the component reads the flag, the hook does not. */
const FLAG_IN_A_COMPONENT: Record<string, string> = {
}

describe('the chat panel\'s body', () => {
  const files = hookFiles()

  it('the walk reaches the hooks it is about', () => {
    expect(files.length).toBeGreaterThan(60)
    for (const f of ['hooks/useFullscreen.tsx', 'hooks/useSessionServers.ts', 'components/sessions/SessionSupervisionBar.tsx', 'hooks/usePhoneOverlayHistory.ts', 'hooks/useSessionHistory.ts', 'hooks/useShownReadLane.ts']) {
      expect(files, f).toContain(f)
    }
  })

  it('reads the home page\'s shown flag nowhere on every render: the signal, or the flag on a branch', () => {
    const always = files.filter((f) => /\buseContext\(RouteShownContext\)/.test(code(read(f)))).sort()
    expect(always, 'a hook the panel\'s body calls reads RouteShownContext on every render, so Home going away and coming back runs every chat\'s body: read RouteShownSignalContext and watch it (isShown, whileShown)')
      .toEqual(Object.keys(FLAG_IN_A_COMPONENT).sort())
    const branch = files.filter((f) => /\buse\(RouteShownContext\)/.test(code(read(f)))).sort()
    expect(branch, 'reads the flag on a branch: say which panel takes the branch, and why it shows something else for it').toEqual(Object.keys(FLAG_ON_A_BRANCH).sort())
    // On a branch: each read follows a condition on its own line (`&& use(`, `? use(`, or after an early return).
    const hook = code(read('hooks/useFullscreen.tsx'))
    expect(hook).toMatch(/const away = isFullscreen && keepAcrossRoutes && use\(RouteShownContext\) === false;/)
    expect(hook).toMatch(/if \(!wanted\) return null;\s*if \(inHomePage && use\(RouteShownContext\) === false\) return '<away>';/)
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
 * it) that take a value from the router. The first three read no location on a draw. The rest
 * mount when asked for (a dialog, a menu, a drawer, a draft panel) as far as the draw tests show:
 * tests/web/session-panel-draws.test.ts finds a panel at rest, and one with its Files view open,
 * drawing nothing for a move of the URL. They are listed, not each cleared by reading.
 *
 * 2026-12-18: the trigger pill and the plugin slots of every panel's header, the Files view, the
 * file view, the Board pane, an inbox letter, an error's settings link, the approval prompt and
 * the plugin app pane each called useNavigate(), which reads the location: every part of them on
 * screen ran again on every move of the URL. They take useStableNavigate now.
 */
const PANEL_ROUTER: readonly string[] = [
  'contexts/RoutePathname.tsx',
  'hooks/useFullscreen.tsx',
  'hooks/useStableNavigate.ts',
  'components/chat/AskObjectDrawer.tsx',
  'components/org/AgentMemoryPanel.tsx',
  'components/sessions/HostGateErrorBar.tsx',
  'components/sessions/LockedEngineNote.tsx',
  'components/sessions/ModelPicker.tsx',
  'components/sessions/SessionPathSelector.tsx',
  'components/settings/SettingsSection.tsx',
  'components/tasks/QuoteInSessionItem.tsx',
  'components/tasks/TaskFieldEditor.tsx',
  'components/tasks/TaskStatusControl.tsx',
  'components/topics/topic-entry.tsx',
  'plugins/LinkCaptureHost.tsx',
]

describe('what a chat panel mounts', () => {
  it('takes a value from the router only in the files listed', () => {
    const router = /import\s+(?!type\b)[^;]*?from\s+['"]react-router(?:-dom)?['"]/
    const found = reached(PANEL, new Set(['components/sessions/SessionChatHistory.tsx'])).filter((f) => router.test(read(f))).sort()
    expect(found, 'a file a chat panel reaches takes a value from the router: a part of the panel that is on screen at rest must use useStableNavigate (useNavigate, useLocation and <Link> read the location, new on every move of the URL); if it mounts only when asked for, list it').toEqual([...PANEL_ROUTER].sort())
  })
})
