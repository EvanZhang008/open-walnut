/**
 * Ratchet: a component that only acts on the notifications (`notify`, a dismiss, a mark read)
 * reads their actions alone (useNotificationActions), never the whole value (useNotifications).
 *
 * The whole value is new on every toast raised or dismissed and every change of the feed, and
 * React draws every reader of it. The chat panel's body read it for `notify` alone, so each toast
 * ran the body of every open chat (2026-12-17; web/src/contexts/notifications/notification-context.ts).
 * tests/web/session-panel-draws.test.ts holds it for the panel on a mounted page; this holds it
 * for every other reader by its source.
 *
 * Fails when a `useNotifications()` call takes only actions from it. KNOWN lists the readers
 * left as they were, each with how many such calls it makes and its reason; one that is fixed
 * leaves the list (a stale entry fails too), so it only shrinks. A call in a form this cannot
 * read the names of (`const n = useNotifications()`, `useNotifications().feed`) is listed apart
 * (OTHER_FORM), so a reader cannot pass by taking the value whole.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve('web/src')
const ACTIONS = new Set(['notify', 'dismissToast', 'pinToast', 'markAllRead', 'markLocalRead', 'dismissFeed', 'markReadByKey'])

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(path.relative(WEB, p).split(path.sep).join('/'))
  }
  return out
}

/** The code alone: no block comment, no line comment. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const DESTRUCTURED = /const \{([^}]*)\} = useNotifications\(\)/g

/** `file:names` of each `const { ... } = useNotifications()` that takes actions alone, with how many calls of that file take those names. */
function actionOnlyReaders(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const file of walk(WEB)) {
    for (const m of code(fs.readFileSync(path.join(WEB, file), 'utf-8')).matchAll(DESTRUCTURED)) {
      const names = m[1]!.split(',').map((n) => n.split(':')[0]!.trim()).filter(Boolean)
      if (!names.length || !names.every((n) => ACTIONS.has(n))) continue
      const key = `${file}:${names.sort().join(',')}`
      out[key] = (out[key] ?? 0) + 1
    }
  }
  return out
}

/** Calls of the whole hook in any other form than `const { ... } = useNotifications()`, by file. */
function otherFormReaders(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const file of walk(WEB)) {
    const text = code(fs.readFileSync(path.join(WEB, file), 'utf-8'))
    const calls = (text.match(/\buseNotifications\(/g)?.length ?? 0) - (text.match(/\bfunction useNotifications\(/g)?.length ?? 0)
    const other = calls - (text.match(DESTRUCTURED)?.length ?? 0)
    if (other) out[file] = other
  }
  return out
}

/** Readers of the whole value that take actions alone, left as they were: how many calls, and why. */
const KNOWN: Record<string, { calls: number; why: string }> = {
  'components/tasks/NavigationSections.tsx:notify': { calls: 1, why: 'the task list, above no chat: left with the list\'s own redraw work' },
  'components/tasks/QuickSortView.tsx:dismissToast,notify': { calls: 1, why: 'the task list, above no chat: left with the list\'s own redraw work' },
  'components/tasks/TodoPanel.tsx:notify': { calls: 1, why: 'the task list, above no chat: left with the list\'s own redraw work' },
  'components/tasks/TodoSectionTabs.tsx:notify': { calls: 1, why: 'the task list, above no chat: left with the list\'s own redraw work' },
  'components/tasks/useHomeFilters.ts:dismissToast,notify,pinToast': { calls: 2, why: 'the task list, above no chat: left with the list\'s own redraw work' },
  'components/tasks/useHomeFilters.ts:notify': { calls: 1, why: 'the task list, above no chat: left with the list\'s own redraw work' },
  'pages/MainPage.tsx:dismissToast,notify': { calls: 1, why: 'the home page, above every home chat: left with the page\'s own redraw work. Its panels\' props hold through a draw of it (tests/web/main-page-panel-props.test.ts), so no chat draws for a toast' },
}

/** Calls whose names this cannot read: each takes a value that does change (the feed), not an action. */
const OTHER_FORM: Record<string, number> = {
  'components/board/kanban/useKanbanBoard.ts': 1,
}

describe('readers of the notifications', () => {
  it('take the actions alone through useNotificationActions', () => {
    expect(actionOnlyReaders(), 'a component that only acts on the notifications draws for every toast: read useNotificationActions() instead').toEqual(Object.fromEntries(Object.entries(KNOWN).map(([k, v]) => [k, v.calls])))
  })

  it('call the whole hook in no form whose names cannot be read', () => {
    expect(otherFormReaders(), 'a call of useNotifications() that is not `const { ... } = useNotifications()`: write it so (the names it takes are then read above), or list it with the value it takes').toEqual(OTHER_FORM)
  })

  it('the actions are one value for the provider\'s life', () => {
    const provider = fs.readFileSync(path.join(WEB, 'contexts/notifications/NotificationProvider.tsx'), 'utf-8')
    // Each action is a useCallback over stable things only, so the memo below never makes a new value.
    const memo = /const actions = useMemo<NotificationActions>\(\s*\(\) => \(\{([^}]*)\}\),\s*\[([^\]]*)\],/.exec(provider)
    expect(memo, 'NotificationProvider builds the actions in one useMemo').not.toBeNull()
    const names = (s: string) => s.split(',').map((n) => n.trim()).filter(Boolean).sort()
    expect(names(memo![1]!)).toEqual([...ACTIONS].sort())
    expect(names(memo![2]!)).toEqual([...ACTIONS].sort())
    for (const name of ACTIONS) {
      const def = new RegExp(`const ${name} = useCallback\\(`).exec(provider)
      expect(def, `${name} is a useCallback`).not.toBeNull()
      // Its deps: nothing, or other actions of this list.
      const rest = provider.slice(def!.index)
      const deps = /\n  \}, \[([^\]]*)\]\);/.exec(rest)
      expect(deps, `${name} has a deps list`).not.toBeNull()
      for (const dep of names(deps![1]!)) expect(ACTIONS.has(dep), `${name} depends on ${dep}, which is not an action: its identity may change`).toBe(true)
    }
  })
})
