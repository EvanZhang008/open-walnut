/**
 * What the home page hands each chat panel holds through a draw of the page.
 *
 * The home page draws for much that is no chat's: a toast (it reads the whole notifications
 * value), a task picked, the task panel shown or hidden. Its chat panels are memos, so they stay
 * out of that draw as long as every prop is the value it was. One prop written as a new function
 * or object on each draw (`onClose={(id) => close(id)}`) runs the body of every chat on Home for
 * every toast, and the draw tests cannot see it: they mount panels under a stand-in for the page
 * (tests/web/helpers/panel-rig.ts). So the page's own source is held here:
 *  - the props it hands a panel are the ones listed, each a name or a plain test of names, never
 *    a function or an object written in place;
 *  - each handler is made once by a hook that keeps its identity (useLeanCallback, useCallback),
 *    with the dependencies listed: one more dependency is one more reason for it to be new.
 * The mounted check is the browser's: tests/e2e/browser/click-draws-heavy.spec.ts draws the real
 * page (a task link, a session opened from the taskbar) and reads no body run in any chat on Home.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve('web/src')
const page = fs.readFileSync(path.join(WEB, 'pages/MainPage.tsx'), 'utf-8')

/** The `<SessionPanel ... />` the page draws for a column. */
function panelTag(): string {
  const start = page.indexOf('<SessionPanel key={keptChatKey(keptChat, sid)}')
  expect(start, 'the home page draws its chat panels as <SessionPanel key={keptChatKey(keptChat, sid)} ...>').toBeGreaterThan(-1)
  const end = page.indexOf('/>', start)
  return page.slice(start, end)
}

/** Each prop of the tag with the expression it is given (a spread's props by the name inside it). */
function propsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/\b(\w+)=(?:\{([^{}]*)\}|"([^"]*)")/g)) out[m[1]!] = m[2] ?? JSON.stringify(m[3])
  for (const m of tag.matchAll(/\{\.\.\.\(([^?]+)\? \{ (\w+): (\w+) \} : \{\}\)\}/g)) out[m[2]!] = `${m[1]!.trim()} ? ${m[3]} : (absent)`
  return out
}

/** The props, as they stood on 2026-12-18. */
const PROPS: Record<string, string> = {
  key: 'keptChatKey(keptChat, sid)',
  sessionId: 'sid',
  viewPlace: '"home-column"',
  locked: 'slot.locked',
  onToggleLock: 'handleToggleLockSession',
  onMinimize: 'phoneLayout ? undefined : handleMinimizeSession',
  onTaskCompleted: 'columnComplete.onTaskCompleted',
  onClose: 'handleClosePanel',
  onRestoredGone: 'restoredColumnIdsRef.current.has(sid) ? handleRestoredGone : (absent)',
  onLocateTask: 'handleLocateTaskById',
  onOpenTaskDetail: 'handleOpenTaskDetailById',
  onSessionClick: 'handleSessionClick',
  onSessionReplaced: 'handleSessionReplaced',
  onOpenForkDraft: 'handleOpenForkDraft',
  phoneLayer: 'phoneLayout && idx === mobileActiveIdx',
  phoneDeepLinkBaseUrl: 'phoneDeepLinkBase',
}

/** Each handler the page hands a panel: the hook that makes it, and what it depends on. */
const HANDLERS: Record<string, string> = {
  handleToggleLockSession: 'useLeanCallback []',
  handleMinimizeSession: 'useLeanCallback []',
  handleClosePanel: 'useLeanCallback [columnComplete.release, handleCloseSession]',
  handleRestoredGone: 'useLeanCallback []',
  handleLocateTaskById: 'useLeanCallback [handleFocusTask, showTaskPanel]',
  handleOpenTaskDetailById: 'useLeanCallback [openDetailOf]',
  handleSessionClick: 'useLeanCallback [openSessionOrToast]',
  handleSessionReplaced: 'useLeanCallback []',
  handleOpenForkDraft: 'useLeanCallback [openDraftColumn]',
}

/** `hook [deps]` of a `const name = hook((...) => { ... }, [deps]);` written at the component's own indent. */
function madeBy(text: string, name: string): string | null {
  const start = new RegExp(`\\n  const ${name} = (use\\w+)\\(`).exec(text)
  if (!start) return null
  const deps = /\n  \}, \[([^\]]*)\]\);/.exec(text.slice(start.index))
  return deps ? `${start[1]} [${deps[1]!.trim()}]` : null
}

describe('the props the home page hands a chat panel', () => {
  it('are the ones listed, each a name or a plain test of names', () => {
    const tag = panelTag()
    expect(propsOf(tag), 'a prop of Home\'s chat panels changed: a value that is new on a draw of the page runs every chat\'s body for a toast').toEqual(PROPS)
    expect(tag, 'a function written in place is new on every draw of the page').not.toMatch(/=>|\bfunction\b/)
    // An object or an array written in place, the conditional spread aside.
    expect(tag.replace(/\{\.\.\.\([^)]*\)\}/g, ''), 'an object or array written in place is new on every draw of the page').not.toMatch(/=\{\s*[[{]/)
  })

  it('each handler keeps its identity: made once by a hook, with the dependencies listed', () => {
    const found = Object.fromEntries(Object.keys(HANDLERS).map((name) => [name, madeBy(page, name)]))
    expect(found, 'a handler Home hands every chat is made another way, or depends on one more value: it is new whenever that value is, and every chat on Home then runs its body').toEqual(HANDLERS)
    const column = fs.readFileSync(path.join(WEB, 'pages/useColumnCompleteClose.ts'), 'utf-8')
    expect(madeBy(column, 'onTaskCompleted')).toBe('useCallback [restorePhase, bringBack]')
    expect(page).toMatch(/const \[phoneDeepLinkBase\] = useState\(/)
  })
})
