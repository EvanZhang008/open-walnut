/**
 * Every list of a team carries the way out of the team, shown at rest.
 *
 * A list of a team is a flyout of the Leader pill (a leader's open workers) or the Worker pill
 * (a worker's leader and its fellow workers). 2026-12-01, the user, on a worker's Team list of 37
 * rows that had no unlink at all: "it shodl show clealrly unlink icon in current task also in
 * leader of the workder so that I can unlink". The leader's list had the icon, drawn at 45 %
 * of the muted grey until the row was pointed at.
 *
 * This fails when:
 *  - a component draws a list of a team (`leader-subtasks-flyout`) without the one unlink key
 *    (TeamUnlinkButton), so a new team list cannot ship with no way out;
 *  - the Worker pill's list loses the icon on the leader's row or on the task's own row;
 *  - the key leaves the button family, or a rule hides or fades it at rest (shown only under the
 *    pointer, or with focus).
 * In a real page: tests/e2e/browser/subtask-pill.spec.ts and team-menu-release.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIR = 'web/src'
const LIST = 'leader-subtasks-flyout'
const KEY = 'leader-sub-unlink'
const KEY_FILE = 'web/src/components/tasks/TeamUnlinkButton.tsx'

function tsxFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...tsxFiles(rel))
    else if (e.name.endsWith('.tsx')) out.push(rel)
  }
  return out
}
function cssFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...cssFiles(rel))
    else if (e.name.endsWith('.css')) out.push(rel)
  }
  return out
}
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** Source without its comments, so a word in a comment never counts as code. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** True when a source names the team list's class anywhere in its code (a literal, a template, a helper call). */
const drawsTeamList = (body: string) => new RegExp(`(?<![\\w-])${LIST}(?![\\w-])`).test(body.replace(/data-testid="[^"]*"/g, ''))

/** What is wrong with one component that draws a list of a team; empty when nothing is. */
export function teamListProblems(file: string, src: string): string[] {
  const body = code(src)
  if (!drawsTeamList(body)) return []
  const problems: string[] = []
  if (!/<TeamUnlinkButton\b/.test(body)) problems.push(`${file}: a list of a team with no unlink key (TeamUnlinkButton)`)
  // The unlink is the one shared key: a second, hand-made one drifts from it.
  if (new RegExp(`className="[^"]*\\b${KEY}(?![\\w-])`).test(body)) problems.push(`${file}: draws its own .${KEY} instead of TeamUnlinkButton`)
  return problems
}

/** CSS rules that hide or fade the unlink key at rest; empty when none does. */
export function hiddenAtRest(file: string, css: string): string[] {
  const problems: string[] = []
  for (const m of code(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1]!.trim(), decls = m[2]!
    // Each comma part on its own: the key itself, never the gap that stands in for it.
    if (!selector.split(',').some((part) => new RegExp(`\\.${KEY}(?![\\w-])`).test(part))) continue
    const opacity = decls.match(/(^|[;\s])opacity\s*:\s*([\d.]+)/)?.[2]
    const hides = (opacity !== undefined && Number(opacity) < 1) || /(^|[;\s])(visibility\s*:\s*hidden|display\s*:\s*none)/.test(decls)
    // The reverse too: a rule that shows it only under the pointer or with focus means it rests hidden.
    const revealed = /:(hover|focus|focus-visible|focus-within)/.test(selector) && /(^|[;\s])(opacity|visibility|display)\s*:/.test(decls)
    if (hides || revealed) problems.push(`${file}: ${selector.replace(/\s+/g, ' ')} { ${decls.trim().replace(/\s+/g, ' ')} }`)
  }
  return problems
}

describe('every list of a team carries the unlink key, shown at rest', () => {
  const files = tsxFiles(DIR)

  it('finds the two lists of a team', () => {
    const lists = files.filter((f) => drawsTeamList(code(read(f))))
    expect(lists).toContain('web/src/components/tasks/LeaderPill.tsx')
    expect(lists).toContain('web/src/components/tasks/SubtaskPill.tsx')
  })

  it('each list of a team draws the one unlink key', () => {
    expect(files.filter((f) => f !== KEY_FILE).flatMap((f) => teamListProblems(f, read(f)))).toEqual([])
  })

  it("a worker's list ends its leader's row and its own row in the key, and both leave the team", () => {
    const src = code(read('web/src/components/tasks/SubtaskPill.tsx'))
    const keys = [...src.matchAll(/<TeamUnlinkButton\b[\s\S]*?\/>/g)].map((m) => m[0])
    expect(keys).toHaveLength(2)
    for (const key of keys) expect(key).toMatch(/onRelease=\{leave\}/)
    // One on the leader's row (its id), one on the task's own row.
    expect(keys.filter((k) => /taskId=\{leaderId\}/.test(k))).toHaveLength(1)
    expect(keys.filter((k) => /taskId=\{w\.id\}/.test(k))).toHaveLength(1)
    expect(src).toMatch(/w\.id === task\.id \? \(\s*<TeamUnlinkButton/)
    expect(src).toMatch(/store\.reparentTask\(task\.id, null\)/)
  })

  it('the key is the family\'s small icon key, and no rule hides or fades it at rest', () => {
    expect(code(read(KEY_FILE))).toMatch(new RegExp(`className="btn btn-icon btn-sm btn-danger ${KEY}"`))
    expect(cssFiles('web/src/styles').flatMap((f) => hiddenAtRest(f, read(f)))).toEqual([])
  })

  it('fails on a team list with no key, a hand-made key, and a key faded until hover', () => {
    expect(teamListProblems('x.tsx', `<div className="${LIST} wn-menu"><ul /></div>`)).toHaveLength(1)
    expect(teamListProblems('x.tsx', `<div className="${LIST}"><button className="${KEY}" /><TeamUnlinkButton /></div>`)).toHaveLength(1)
    expect(teamListProblems('x.tsx', `<div className="${LIST}"><TeamUnlinkButton testId="t" /><span className="${KEY}-gap" /></div>`)).toEqual([])
    expect(teamListProblems('x.tsx', `// ${LIST}\n<div className="other" />`)).toEqual([])
    // Written as a template or through a helper, it is still a list of a team; a longer name is not.
    expect(teamListProblems('x.tsx', `<div className={\`${LIST} \${extra}\`} />`)).toHaveLength(1)
    expect(teamListProblems('x.tsx', `<div className={cx('${LIST}')} />`)).toHaveLength(1)
    expect(teamListProblems('x.tsx', `<div className="my-${LIST}-x" />`)).toEqual([])
    // The rule the leader's list had before.
    expect(hiddenAtRest('x.css', `.${KEY} { color: var(--fg-muted); opacity: 0.45; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.leader-sub-item:hover .${KEY} { opacity: 1; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.${KEY} { visibility: hidden; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.${KEY}-gap, .${KEY} { opacity: 0; }`)).toHaveLength(1)
    expect(hiddenAtRest('x.css', `.${KEY} { flex: 0 0 auto; }\n.${KEY}-gap { flex: 0 0 24px; }`)).toEqual([])
  })
})
