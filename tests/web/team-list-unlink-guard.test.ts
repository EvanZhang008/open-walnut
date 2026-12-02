/**
 * Wherever a task is drawn with its leader or its workers, the way out of the team is there too,
 * shown at rest.
 *
 * 2026-12-01, the user, on a worker's Team list of 37 rows that had no unlink at all: "it shodl
 * show clealrly unlink icon in current task also in leader of the workder so that I can unlink".
 * The leader's list had the icon, drawn at 45 % of the muted grey until the row was pointed at.
 * 2026-12-02, the lead's ruling on those words: every place that shows a team in a worker's or a
 * leader's context can unlink (the workers line under a session's chat, every row of a worker's
 * list, a task's details); the Org page's list stays minimal, as he set it earlier.
 *
 * This fails when:
 *  - a source under web/src reads a team (a task's leader or its workers) and is in none of the
 *    tables below, so a new team display cannot ship with no way out: end its rows in the one
 *    unlink key (TeamUnlinkButton) and add it to ROW_KEY, or say in a table why it needs none;
 *  - a ROW_KEY source loses one of its keys, any source draws a key of its own, or a ROW_MENU
 *    source loses its way out;
 *  - the Worker pill's list loses the icon on the leader's row, the task's own row or the other
 *    workers' rows;
 *  - the key leaves the button family, or a rule hides or fades it at rest (shown only under the
 *    pointer, or with focus).
 * In a real page: tests/e2e/browser/subtask-pill.spec.ts, session-workers-narrow.spec.ts,
 * task-detail-popup.spec.ts and board-kanban-round4.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIR = 'web/src'
const LIST = 'leader-subtasks-flyout'
const KEY = 'team-unlink'
const KEY_FILE = 'web/src/components/tasks/TeamUnlinkButton.tsx'

/** The names a source reads a team by: the link itself, and the helpers that follow it. */
const READS_TEAM = /\b(?:parent_task_id|openSubtasksOf|subtasksOf|workersWorkingOf|matchParentRef|resolveParentRef|releaseCandidates|teamChildren)\b/
/** The modules that hold a team for a view: a source that imports one draws from it. */
const TEAM_MODULE = /from\s+['"][^'"]*\/(?:worker-fold|WorkerFoldTree|useTeamOverview|board-overview-model|board-items-model|task-tree-index|subtask-index|team-menu-model|workers-working)['"]/

/** Each row of the team ends in the unlink key: the source, and the keys it draws by test id. */
const ROW_KEY: Record<string, string[]> = {
  'web/src/components/tasks/LeaderPill.tsx': ['leader-sub-unlink'],
  'web/src/components/tasks/SubtaskPill.tsx': ['worker-team-unlink', 'worker-team-unlink', 'worker-team-release'],
  'web/src/components/sessions/SessionWorkingIndicator.tsx': ['session-worker-unlink'],
  'web/src/components/tasks/TaskDetailPane.tsx': ['tdp-parent-unlink', 'tdp-subtask-unlink'],
  'web/src/components/board/kanban/KanbanDetailTask.tsx': ['kanban-detail-subtask-unlink'],
}
/** A task row with its own menu: the way out is in that menu (and in the row's Leader or Worker pill). */
const ROW_MENU: Record<string, string> = {
  'web/src/components/tasks/TeamMenuItems.tsx': "the kebab's Team rows: Leave leader, Release a worker",
  'web/src/components/tasks/ReleaseWorkerFlyout.tsx': "the kebab's picker of the worker to release",
  'web/src/components/tasks/TaskMenuRows.tsx': "the rows of a task row's menu: Move left takes it out from under its leader",
  'web/src/components/tasks/TodoPanel.tsx': 'the task list nests a worker under its leader; every row carries the menu',
  'web/src/components/tasks/StatusSections.tsx': 'a board row: it carries the menu',
}
/** Reads the link for something that is not a list of a team. */
const NOT_A_TEAM: Record<string, string> = {
  'web/src/components/chat/ChatMessage.tsx': "turns the task ids in a tool call's JSON into links",
  'web/src/components/tasks/AdoptWorkerFlyout.tsx': 'the picker of a task to adopt: it names a candidate\'s current leader, it lists no team',
  'web/src/components/tasks/TaskList.tsx': "counts a leader's done subtasks for its row's n/m",
  'web/src/components/board/kanban/KanbanCardEditor.tsx': "looks up a card's owner while its title is edited",
  'web/src/components/tasks/DisplaySections.tsx': "the Display menu's switch for folding workers under their leader",
}
/** Draws a team with no key on its rows yet: a surface whose rows the user designed himself, so a
 *  key there is his pick (put to the lead, 2026-12-02). Each row opens its task, where the pills are. */
const NO_KEY_YET: Record<string, string> = {
  'web/src/components/tasks/WorkerFoldTree.tsx': "the folded team under a leader's row: each line keeps the one control the user picked (2026-11-11); the row above it carries the Leader pill and the menu",
  'web/src/components/board/TaskBoardPane.tsx': "a leader's Board (Status, Cards, Page): a row or a card opens its task; a card's details end each open subtask in the key",
}
/** The Org page: its list of a team stays minimal (the user, 2026-11-22 to 11-25: avatar, name, a
 *  red dot; nothing else on a row), so the lead's ruling of 2026-12-02 leaves it without the key. */
const ORG_PAGE = 'web/src/components/org/'

function sources(dir: string, ext: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...sources(rel, ext))
    else if (e.name.endsWith(ext)) out.push(rel)
  }
  return out
}
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Source without its comments, so a word in a comment never counts as code. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** True when a source names the team list's class anywhere in its code (a literal, a template, a helper call). */
const drawsTeamList = (body: string) => new RegExp(`(?<![\\w-])${LIST}(?![\\w-])`).test(body.replace(/data-testid="[^"]*"/g, ''))
/** True when a source reads a team: the link, a helper that follows it, or the team list's class. */
export const readsTeam = (src: string) => { const body = code(src); return READS_TEAM.test(body) || TEAM_MODULE.test(body) || drawsTeamList(body) }

/** Which table a source that reads a team is in; undefined when it is in none. */
export function tableOf(file: string): 'row-key' | 'row-menu' | 'not-a-team' | 'no-key-yet' | 'org-page' | undefined {
  if (file in ROW_KEY) return 'row-key'
  if (file in ROW_MENU) return 'row-menu'
  if (file in NOT_A_TEAM) return 'not-a-team'
  if (file in NO_KEY_YET) return 'no-key-yet'
  if (file.startsWith(ORG_PAGE)) return 'org-page'
  return undefined
}

/** What is wrong with one source that ends its team rows in the key; empty when nothing is. `want`:
 *  the test ids of the keys it must draw, one per key. */
export function rowKeyProblems(file: string, src: string, want: readonly string[]): string[] {
  const body = code(src)
  const drawn = [...body.matchAll(/<TeamUnlinkButton\b[\s\S]*?\/>/g)].map((m) => m[0].match(/testId="([^"]+)"/)?.[1] ?? '(no test id)')
  const problems: string[] = []
  if (!drawn.length) problems.push(`${file}: a team with no unlink key (TeamUnlinkButton)`)
  else if ([...drawn].sort().join(' ') !== [...want].sort().join(' ')) problems.push(`${file}: draws the keys [${drawn.join(', ')}], its rows need [${want.join(', ')}]`)
  return problems
}
/** The unlink is the one shared key: its class written anywhere else is a hand-made second one. */
export const handMadeKey = (src: string) => new RegExp(`(?<![\\w-])${KEY}(?![\\w-])`).test(code(src).replace(/querySelector(?:All)?(?:<[^>]*>)?\([^)]*\)/g, ''))
/** True when a task row's menu source still holds a way out of the team. */
export const menuHoldsWayOut = (src: string) => /\breparentTask\([^()]*,\s*null\s*\)|\bonUnparent\b|<TaskKebabMenu\b|<TeamMenuItems\b/.test(code(src))

/** CSS rules that hide or fade the unlink key at rest; empty when none does. */
export function hiddenAtRest(file: string, css: string): string[] {
  const problems: string[] = []
  for (const m of code(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1]!.trim(), decls = m[2]!
    // Each comma part on its own: the key itself, never a longer name that starts with it.
    if (!selector.split(',').some((part) => new RegExp(`\\.${KEY}(?![\\w-])`).test(part))) continue
    const opacity = decls.match(/(^|[;\s])opacity\s*:\s*([\d.]+)/)?.[2]
    const hides = (opacity !== undefined && Number(opacity) < 1) || /(^|[;\s])(visibility\s*:\s*hidden|display\s*:\s*none)/.test(decls)
    // The reverse too: a rule that shows it only under the pointer or with focus means it rests hidden.
    const revealed = /:(hover|focus|focus-visible|focus-within)/.test(selector) && /(^|[;\s])(opacity|visibility|display)\s*:/.test(decls)
    if (hides || revealed) problems.push(`${file}: ${selector.replace(/\s+/g, ' ')} { ${decls.trim().replace(/\s+/g, ' ')} }`)
  }
  return problems
}

describe('every team drawn in a page carries the way out, shown at rest', () => {
  const files = sources(DIR, '.tsx').filter((f) => f !== KEY_FILE)
  const readers = files.filter((f) => readsTeam(read(f)))

  it('every source that reads a team is in one table: its rows end in the key, its menu holds the way out, or it says why not', () => {
    const unplaced = readers.filter((f) => !tableOf(f))
    expect(unplaced, 'a new team display: end each row in TeamUnlinkButton and add the file to ROW_KEY (or name it in ROW_MENU or NOT_A_TEAM with the reason)').toEqual([])
  })

  it('no table names a source that no longer reads a team', () => {
    const named = [...Object.keys(ROW_KEY), ...Object.keys(ROW_MENU), ...Object.keys(NOT_A_TEAM), ...Object.keys(NO_KEY_YET)]
    expect(named.filter((f) => !readers.includes(f))).toEqual([])
    expect(new Set(named).size).toBe(named.length)
    // The Org page still has one, so its rule is not a dead line either.
    expect(readers.some((f) => f.startsWith(ORG_PAGE))).toBe(true)
  })

  it('each ROW_KEY source draws exactly its keys, no source draws one of its own, and both lists of a team are among them', () => {
    expect(Object.entries(ROW_KEY).flatMap(([f, want]) => rowKeyProblems(f, read(f), want))).toEqual([])
    expect(files.filter((f) => handMadeKey(read(f)))).toEqual([])
    const lists = files.filter((f) => drawsTeamList(code(read(f))))
    expect(lists.sort()).toEqual(['web/src/components/tasks/LeaderPill.tsx', 'web/src/components/tasks/SubtaskPill.tsx'])
  })

  it("each ROW_MENU source still holds the way out of the team", () => {
    expect(Object.keys(ROW_MENU).filter((f) => !menuHoldsWayOut(read(f)))).toEqual([])
  })

  it("a worker's list ends every row in the key: its leader's and its own leave the team, another worker's releases that worker", () => {
    const src = code(read('web/src/components/tasks/SubtaskPill.tsx'))
    const keys = [...src.matchAll(/<TeamUnlinkButton\b[\s\S]*?\/>/g)].map((m) => m[0])
    expect(keys).toHaveLength(3)
    // The leader's row (its id) and the task's own row both take this task out.
    const leaving = keys.filter((k) => /onRelease=\{leave\}/.test(k))
    expect(leaving).toHaveLength(2)
    expect(leaving.filter((k) => /taskId=\{leaderId\}/.test(k))).toHaveLength(1)
    expect(leaving.filter((k) => /taskId=\{w\.id\}/.test(k))).toHaveLength(1)
    // Every other worker's row releases that worker.
    expect(keys.filter((k) => /taskId=\{w\.id\}/.test(k) && /onRelease=\{\(\) => release\(w\)\}/.test(k))).toHaveLength(1)
    expect(src).toMatch(/w\.id === task\.id \? \(\s*<TeamUnlinkButton/)
    expect(src).toMatch(/store\.reparentTask\(task\.id, null\)/)
    expect(src).toMatch(/store\.reparentTask\(w\.id, null\)/)
  })

  it('the key is the family\'s small icon key, and no rule hides or fades it at rest', () => {
    expect(code(read(KEY_FILE))).toMatch(new RegExp(`className="btn btn-icon btn-sm btn-danger ${KEY}"`))
    expect(sources('web/src/styles', '.css').flatMap((f) => hiddenAtRest(f, read(f)))).toEqual([])
  })

  it('fails on a new team display, a team with no key, a hand-made key, a menu with no way out, and a key faded until hover', () => {
    // A source that reads the link, a helper or the list's class reads a team; a comment does not.
    expect(readsTeam('const kids = tasks.filter((t) => t.parent_task_id === id)')).toBe(true)
    expect(readsTeam('const kids = openSubtasksOf(tasks, id)')).toBe(true)
    expect(readsTeam(`<div className={\`${LIST} \${extra}\`} />`)).toBe(true)
    expect(readsTeam(`<div className={cx('${LIST}')} />`)).toBe(true)
    expect(readsTeam(`// parent_task_id, ${LIST}\n<div className="my-${LIST}-x" />`)).toBe(false)
    expect(readsTeam('const parentTaskIdOfSomethingElse = 1')).toBe(false)
    // A new file is in no table; the Org page's files are in its own.
    expect(tableOf('web/src/components/tasks/NewTeamStrip.tsx')).toBeUndefined()
    expect(tableOf('web/src/components/org/OrgNewList.tsx')).toBe('org-page')
    expect(tableOf(Object.keys(ROW_KEY)[0]!)).toBe('row-key')
    expect(tableOf(Object.keys(NO_KEY_YET)[0]!)).toBe('no-key-yet')
    // A team read through a module that holds it for a view.
    expect(readsTeam("import { useWorkerFold } from './worker-fold'")).toBe(true)
    expect(readsTeam("import { useTeamOverview } from './useTeamOverview';")).toBe(true)
    expect(readsTeam("import { x } from './worker-folder-colors'")).toBe(false)
    // The keys a source must draw: none, one missing, and all of them.
    expect(rowKeyProblems('x.tsx', `<div className="${LIST} wn-menu"><ul /></div>`, ['a'])).toHaveLength(1)
    expect(rowKeyProblems('x.tsx', '<div><TeamUnlinkButton testId="a" onRelease={go} /></div>', ['a', 'b'])).toHaveLength(1)
    expect(rowKeyProblems('x.tsx', '<div><TeamUnlinkButton testId="a" /><TeamUnlinkButton\n testId="b" /></div>', ['b', 'a'])).toEqual([])
    // A hand-made key, however its class is written; a longer name and a test's selector are not one.
    expect(handMadeKey(`<button className="btn ${KEY}" />`)).toBe(true)
    expect(handMadeKey(`<button className={\`btn ${KEY} \${x}\`} />`)).toBe(true)
    expect(handMadeKey(`<button className={cx('btn', '${KEY}')} />`)).toBe(true)
    expect(handMadeKey(`<span className="${KEY}-gap" />`)).toBe(false)
    expect(handMadeKey(`list.querySelectorAll<HTMLElement>('.${KEY}')`)).toBe(false)
    // A menu's way out.
    expect(menuHoldsWayOut('store.reparentTask(task.id, null)')).toBe(true)
    expect(menuHoldsWayOut('store.reparentTask(task.id, leader.id)')).toBe(false)
    expect(menuHoldsWayOut('// onUnparent\nconst x = 1')).toBe(false)
    // The rule the leader's list had before.
    expect(hiddenAtRest('x.css', `.${KEY} { color: var(--fg-muted); opacity: 0.45; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.leader-sub-item:hover .${KEY} { opacity: 1; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.${KEY} { visibility: hidden; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.${KEY}-gap, .${KEY} { opacity: 0; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.leader-sub-item > .${KEY} { margin-top: 2px; }\n.${KEY}-gap { opacity: 0; }`)).toEqual([])
  })
})
