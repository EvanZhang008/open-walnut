/**
 * Ratchet: who reads the WHOLE task store context.
 *
 * `useTasksContext` / `useTasksContextSafe` hand a component the rows and the writes in one value,
 * which changes on every task write: every reader draws again for a status write of a task it does
 * not show. A component that shows one row reads it with `useStoreTask` (drawn only when that row
 * changes); a hook or panel that only WRITES reads `useTaskStoreActions` (never redrawn by the
 * rows). 2026-11-20: the Org threads hook took the full context for `predictStatus`, and the open
 * chat it is mounted in (SessionPanelBody) drew once per agent status write
 * (tests/e2e/browser/app-responsiveness-budget.spec.ts:215 caught it on main).
 *
 * The list below is every reader today. A new one fails until it is listed here with why it
 * needs the rows themselves; one that stops reading the context is removed. The count only falls.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const WEB_SRC = join(__dirname, '../../web/src')

const READERS = new Set([
  'apps/mail/MailRouterRows.tsx', 'apps/mail/MailRouterSettings.tsx',
  'components/board/kanban/BoardKanban.tsx', 'components/board/kanban/KanbanCardEditor.tsx', 'components/board/kanban/KanbanDetailTask.tsx',
  'components/board/kanban/useKanbanBoard.ts', 'components/board/TaskBoardPane.tsx', 'components/board/useTeamOverview.ts',
  'components/calendar/CalendarSidePanel.tsx', 'components/calendar/QuickCreatePopover.tsx', 'components/chat/MentionPalette.tsx',
  'components/common/OperationErrorBridge.tsx', 'components/dock/FocusDock.tsx', 'components/layout/PageSideBar.tsx',
  'components/layout/ScratchpadHost.tsx', 'components/notes/slash-commands/SlashCommandPortal.tsx',
  'components/org/OrgAlertSnooze.tsx', 'components/org/OrgTaskRail.tsx',
  // The agents' names of the thread search hits (threads_search), one lookup for every row.
  'components/tasks/ThreadSearchRows.tsx',
  'components/sessions/AppTaskbar.tsx', 'components/sessions/DraftSessionPanel.tsx', 'components/sessions/EditableSessionTitle.tsx',
  'components/sessions/TaskQuickActions.tsx',
  'components/settings/sections/TriageRoutingRules.tsx',
  'components/tasks/AdoptWorkerFlyout.tsx', 'components/tasks/AgentSearchResultRows.tsx', 'components/tasks/BulkTaskSettings.tsx',
  'components/tasks/HomeBoardSheet.tsx', 'components/tasks/PhoneTaskDetailHead.tsx',
  'components/tasks/PluginFieldPicker.tsx', 'components/tasks/ProjectDetailPane.tsx', 
  'components/tasks/QuickSortFilter.tsx', 'components/tasks/QuickSortView.tsx', 'components/tasks/ReleaseWorkerFlyout.tsx',
  'components/tasks/TaskDetailEdits.tsx', 'components/tasks/TaskDetailPane.tsx',
  'components/tasks/TaskViewSurface.tsx', 'components/tasks/TeamMenuItems.tsx',
  'components/tasks/TodoPanel.tsx',
  'contexts/TasksContext.tsx', 'hooks/useFocusBar.ts', 'hooks/useProjectActions.ts',
  'pages/CalendarPage.tsx', 'pages/DashboardPage.tsx', 'pages/MainPage.tsx', 'pages/OrgPage.tsx',
  'popout/ExtHomeTasks.tsx', 'popout/ExtTaskDetail.tsx', 'popout/PopoutExtPanel.tsx', 'popout/PopoutExtTasks.tsx', 'popout/useExtAsks.ts',
  'undo/TaskUndoContext.tsx',
])

/** Hooks an open chat keeps mounted: they never take the full context (the incident). */
const NEVER = ['components/org/useOrgThreads.ts', 'components/board/kanban/useKanbanWrites.ts', 'components/sessions/SessionPanel.tsx']

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p)
  }
  return out
}

const CALL = /\buseTasksContext(?:Safe)?\(/

function readers(): string[] {
  return sourceFiles(WEB_SRC)
    .filter((f) => CALL.test(readFileSync(f, 'utf8')))
    .map((f) => relative(WEB_SRC, f).split('\\').join('/'))
    .sort()
}

describe('who reads the whole task store context', () => {
  const found = readers()

  it('the scan sees the readers it pins', () => {
    expect(found).toContain('components/tasks/TodoPanel.tsx')
    expect(found.length).toBeGreaterThan(20)
  })

  it('no new file reads the whole context', () => {
    const added = found.filter((f) => !READERS.has(f))
    expect(added, `${added.join(', ')} read the whole task store context, which changes on every task write. Show one row with useStoreTask, write with useTaskStoreActions, or list it in READERS with why it needs the rows.`).toEqual([])
  })

  it('the list names only files that still read it', () => {
    const gone = [...READERS].filter((f) => !found.includes(f)).sort()
    expect(gone, `no longer read the context; remove from READERS:\n${gone.join('\n')}`).toEqual([])
  })

  it('the hooks an open chat keeps mounted take the writes only', () => {
    for (const rel of NEVER) {
      const src = readFileSync(join(WEB_SRC, rel), 'utf8')
      expect(CALL.test(src), `${rel} must use useStoreTask or useTaskStoreActions, never the whole context`).toBe(false)
    }
  })
})

/**
 * A task row's pieces read their own rows, never the whole context: a reader of it draws again for
 * every task write anywhere, even under the list Home holds while it is away (React 19 schedules
 * each reader of a context whose outer provider changed past an inner provider of the same context:
 * react-dom propagateParentContextChanges; tests/web/home-away-holds-tasks.test.ts shows it).
 * 2026-12-11, his data under live traffic: the Leader, worker and PR pills, the status control and
 * the Watch mark read the whole list on every row, and each Leader pill's closed adopt flyout
 * indexed all of it, for every task write on the page.
 *
 * Found from the source: every module the task list (TodoPanel.tsx) imports, followed through its
 * imports. A reader there fails unless it is named here with why it is not drawn per row.
 */
const ROW_REACHED_READERS: Record<string, string> = {
  'contexts/TasksContext.tsx': 'the store itself',
  'undo/TaskUndoContext.tsx': 'the undo provider, mounted once in the app shell; the list reads only its hook',
  'hooks/useFocusBar.ts': 'the focus bar provider\'s hook, mounted once in the app shell',
  'components/tasks/AdoptWorkerFlyout.tsx': 'reads it only while open (OpenAdoptWorkerFlyout)',
  'components/tasks/TeamMenuItems.tsx': 'a task menu\'s rows, mounted while the menu is open',
  'components/tasks/ReleaseWorkerFlyout.tsx': 'a task menu\'s flyout, mounted while it is open',
  'components/tasks/PluginFieldPicker.tsx': 'a task or project menu\'s picker, mounted while it is open',
  'components/tasks/BulkTaskSettings.tsx': 'a project menu\'s dialog, mounted while it is open',
  'hooks/useProjectActions.ts': 'a project menu\'s writes, mounted while the menu is open',
  'components/tasks/ProjectDetailPane.tsx': 'one project\'s detail, mounted while it is open',
  'components/tasks/AgentSearchResultRows.tsx': 'search results, mounted while a search runs',
  'components/tasks/ThreadSearchRows.tsx': 'search results, mounted while a search runs',
  'components/chat/MentionPalette.tsx': 'a composer\'s @ palette, mounted while it is open',
}
const ROW_START = join(WEB_SRC, 'components/tasks/TodoPanel.tsx')
const IMPORT = /^import\s+(?!type\b)[^'";]*?from\s+['"]([^'"]+)['"]/gm

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? join(WEB_SRC, spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null
  if (!base) return null
  for (const f of [`${base}.tsx`, `${base}.ts`, join(base, 'index.ts'), join(base, 'index.tsx'), base]) {
    try { if (f.startsWith(WEB_SRC) && statSync(f).isFile()) return f } catch { /* not this one */ }
  }
  return null
}

/** Every module the task list reaches through its imports (the store's own module a leaf). */
function reachedFromTaskList(): Set<string> {
  const seen = new Set<string>()
  const stack = [ROW_START]
  while (stack.length) {
    const f = stack.pop()!
    if (seen.has(f)) continue
    seen.add(f)
    if (f.endsWith(join('contexts', 'TasksContext.tsx'))) continue
    for (const m of readFileSync(f, 'utf8').matchAll(IMPORT)) {
      const r = resolveImport(f, m[1]!)
      if (r && !seen.has(r)) stack.push(r)
    }
  }
  seen.delete(ROW_START)
  return seen
}

describe('a task row\'s pieces read their own rows', () => {
  const reached = reachedFromTaskList()
  const rel = (f: string) => relative(WEB_SRC, f).split('\\').join('/')
  const reading = [...reached].filter((f) => CALL.test(readFileSync(f, 'utf8'))).map(rel).sort()

  it('the walk reaches the rows and their pills', () => {
    for (const piece of ['components/tasks/StatusSections.tsx', 'components/tasks/LeaderPill.tsx', 'components/tasks/SubtaskPill.tsx', 'components/tasks/PrPill.tsx', 'components/tasks/WatchToggle.tsx', 'components/tasks/TaskStatusControl.tsx']) {
      expect([...reached].map(rel), piece).toContain(piece)
    }
  })

  it('no piece the task list reaches reads the whole context, but the named ones', () => {
    expect(reading.filter((r) => !(r in ROW_REACHED_READERS)), 'read the store\'s rows (useStoreTask, useTaskListSelect, useTaskRowsSelect) or its writes (useTaskStoreActions)').toEqual([])
  })

  it('every named one is still reached and still reads it (the list only shrinks)', () => {
    expect(Object.keys(ROW_REACHED_READERS).filter((a) => !reading.includes(a)), 'take it off ROW_REACHED_READERS').toEqual([])
  })
})
