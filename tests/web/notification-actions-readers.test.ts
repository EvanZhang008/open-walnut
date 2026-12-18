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
 * left as they were, each with its reason; one that is fixed leaves the list (a stale entry
 * fails too), so it only shrinks.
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

/** `file:names` of each `const { … } = useNotifications()` that takes actions alone. */
function actionOnlyReaders(): string[] {
  const out: string[] = []
  for (const file of walk(WEB)) {
    const text = fs.readFileSync(path.join(WEB, file), 'utf-8')
    for (const m of text.matchAll(/const \{([^}]*)\} = useNotifications\(\)/g)) {
      const names = m[1]!.split(',').map((n) => n.split(':')[0]!.trim()).filter(Boolean)
      if (names.length && names.every((n) => ACTIONS.has(n))) out.push(`${file}:${names.sort().join(',')}`)
    }
  }
  return out.sort()
}

/** Readers of the whole value that take actions alone, left as they were, and why. */
const KNOWN: Record<string, string> = {
  'components/tasks/NavigationSections.tsx:notify': 'the task list, above no chat: left with the list\'s own redraw work',
  'components/tasks/QuickSortView.tsx:dismissToast,notify': 'the task list, above no chat: left with the list\'s own redraw work',
  'components/tasks/TodoPanel.tsx:notify': 'the task list, above no chat: left with the list\'s own redraw work',
  'components/tasks/TodoSectionTabs.tsx:notify': 'the task list, above no chat: left with the list\'s own redraw work',
  'components/tasks/useHomeFilters.ts:dismissToast,notify,pinToast': 'the task list, above no chat: left with the list\'s own redraw work (two calls)',
  'components/tasks/useHomeFilters.ts:notify': 'the task list, above no chat: left with the list\'s own redraw work',
  'pages/MainPage.tsx:dismissToast,notify': 'the home page, above every home chat (their props hold, so no chat draws for it): left with the page\'s own redraw work',
}

describe('readers of the notifications', () => {
  it('take the actions alone through useNotificationActions', () => {
    const found = [...new Set(actionOnlyReaders())]
    expect(found, 'a component that only acts on the notifications draws for every toast: read useNotificationActions() instead').toEqual(Object.keys(KNOWN).sort())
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
