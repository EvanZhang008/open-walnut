/**
 * A usage limit's line on a Home row shows its reset time whole, in every view.
 *
 * 2026-12-04: a row whose auto-continue is off read "Auto-continue off resets tomorrow 1:16 AM".
 * Past midnight the reset gains "tomorrow", the line was longer than its row, and its end, the
 * time, was cut: in the Flat view's Needs you line, in the By project row and on a Focus card,
 * each of which drew the tag and the words its own way. The standard ("Text that does not fit"):
 * a time is never cut; a chip's label gives way first.
 *
 * The class: a limit line drawn outside the one component, so nothing says which part gives way.
 * Every limit line is LimitLine (web/src/components/tasks/limit-row.tsx), which draws its own
 * element and marks the lines whose words say a time; the rules of `.limit-line`
 * (status-sections.css) keep those words whole and let the tag's label give way. This file fails
 * when a view draws the tag by itself, when words that say a time are not marked, or when the
 * rules stop saying which part gives way. The pixels are measured in
 * tests/e2e/browser/session-usage-limit.spec.ts (expectResetWhole, with a reset that is always
 * tomorrow, at the panel's width and in a narrow row).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { limitTimeWords } from '../../src/core/sessions/usage-limit-model.js'
import { limitOwnWords, limitRowLine, limitWordsSayTime } from '../../web/src/components/tasks/limit-row-words'
import type { Task } from '../../src/core/types.js'

const WEB = path.resolve(__dirname, '../../web/src')
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? walk(p) : [p]
})
const files = walk(WEB)
const sources = files.filter((f) => /\.tsx$/.test(f)).map((f) => ({ rel: path.relative(WEB, f), src: fs.readFileSync(f, 'utf8') }))
// Stylesheets without their comments, so a rule's selector is all that stands before its brace.
const css = files.filter((f) => /\.css$/.test(f)).map((f) => ({ rel: path.relative(WEB, f), src: fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') }))
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length
const rules = css.flatMap(({ rel, src }) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .flatMap((m) => m[1]!.split(',').map((sel) => ({ rel, sel: sel.trim(), decls: m[2]! }))))

/** The declarations of the one rule for `selector`. */
function rule(selector: string): string {
  const found = rules.filter((r) => r.sel === selector)
  expect(found.length, `one rule for ${selector}`).toBe(1)
  return found[0]!.decls
}

describe('a limit line is drawn by the one component', () => {
  const row = sources.find((f) => f.rel === 'components/tasks/limit-row.tsx')!.src
  const line = row.slice(row.indexOf('export function LimitLine('), row.indexOf('\n}\n', row.indexOf('export function LimitLine(')))

  it('only LimitLine and the summary over the sections draw the tag', () => {
    const drawers = Object.fromEntries(sources.filter(({ src }) => src.includes('<LimitTag')).map(({ rel, src }) => [rel, count(src, /<LimitTag\b/g)]))
    expect(drawers, 'a limit row\'s tag is drawn by <LimitLine line={...} className="..." />, never by <LimitTag> beside words of its own').toEqual({
      'components/tasks/limit-row.tsx': 1, // inside LimitLine
      'components/tasks/StatusSections.tsx': 1, // the summary's "Limited", which has no reset beside it
    })
    expect(line, 'always a tag: the line\'s second column is its').toMatch(/^\s*<LimitTag tag=\{line\.tag\} tone=\{line\.tone\} \/>$/m)
    expect(sources.find((f) => f.rel === 'components/tasks/StatusSections.tsx')!.src).toMatch(/<LimitTag tag="Limited" \/>/)
    // Nothing draws the tag's box by hand either.
    const byHand = sources.filter(({ rel, src }) => rel !== 'components/tasks/limit-row.tsx' && /status-card-limit-tag/.test(src)).map((f) => f.rel)
    expect(byHand).toEqual([])
  })

  it('LimitLine draws its own element, marks the words that say a time, and keeps the words apart from the tag', () => {
    expect(line).toMatch(/<span \{\.\.\.host\} className=\{`\$\{className\} limit-line\$\{limitWordsSayTime\(line\.text\) \? ' limit-line-time' : ''\}`\}>/)
    expect(line, 'the words are an element of their own, the one that stays whole').toMatch(/<span className="limit-line-words">\{line\.text\}<\/span>/)
    // The three views: the Needs you line and the Waiting line of the Flat view, and the pill of every other row.
    const users = Object.fromEntries(sources.filter(({ src }) => src.includes('<LimitLine')).map(({ rel, src }) => [rel, count(src, /<LimitLine\b/g)]))
    expect(users).toEqual({ 'components/tasks/limit-row.tsx': 1, 'components/tasks/StatusSections.tsx': 2 })
  })

  it('the tag\'s label is a child of its badge, so a tag that gives way cuts with an ellipsis', () => {
    expect(row).toMatch(/ status-card-limit-tag[^\n]*`\}><span>\{tag\}<\/span><\/span>;/)
    expect(rule('.badge > *')).toMatch(/min-width: 0; overflow: hidden; text-overflow: ellipsis;/)
  })
})

describe('words that say a time are marked, in every form the product says one', () => {
  const now = new Date(2026, 11, 4, 22, 38).getTime()
  const at = (ms: number) => new Date(now + ms).toISOString()
  const HOUR = 3600_000

  it('every form of a reset time, and none of the sentences without one', () => {
    for (const iso of [at(HOUR), at(3 * HOUR), at(30 * HOUR), at(9 * 24 * HOUR)]) {
      expect(limitWordsSayTime(`resets ${limitTimeWords(iso, now)}`), limitTimeWords(iso, now)).toBe(true)
      expect(limitWordsSayTime(`resets about ${limitTimeWords(iso, now)}`)).toBe(true)
      expect(limitWordsSayTime(`at ${limitTimeWords(iso, now)}`)).toBe(true)
    }
    for (const words of ['now', 'Walnut continues it', 'Continue it when you want', 'Continue it once your limit allows']) {
      expect(limitWordsSayTime(words), words).toBe(false)
    }
  })

  it('a row with a reset ahead says a time, whatever its tag', () => {
    const task = (auto: boolean, resetsAt?: string) => ({ id: 't', title: 'x', phase: 'IN_PROGRESS', user_status: { limit: { auto, ...(resetsAt ? { resetsAt } : {}) } } }) as unknown as Task
    const lines = [
      limitOwnWords(task(false, at(3 * HOUR)), '', now, 'off'), // Auto-continue off
      limitOwnWords(task(false, at(3 * HOUR)), 'Limited, still refusing', now, undefined), // Refused again
      limitOwnWords(task(true, at(3 * HOUR)), '', now, 'off'),
      limitRowLine(task(true, at(3 * HOUR)), '', now, 'waiting'), // Limited
      limitRowLine(task(false, at(3 * HOUR)), '', now, 'waiting'),
    ]
    for (const l of lines) {
      expect(l, 'a line').not.toBeNull()
      expect(l!.text).toMatch(/^resets tomorrow\s1:38\sAM$/)
      expect(limitWordsSayTime(l!.text), `${l!.tag} ${l!.text}`).toBe(true)
    }
    // No reset, or past it: a sentence, which gives way itself.
    expect(limitWordsSayTime(limitOwnWords(task(false), '', now, 'off')!.text)).toBe(false)
    expect(limitWordsSayTime(limitOwnWords(task(false, at(-HOUR)), '', now, undefined)!.text)).toBe(false)
  })
})

describe('in a limit line that says a time, the tag gives way and the time never does', () => {
  it('the line is a grid of three columns: the dot some lines put before it, the tag, the words', () => {
    expect(rule('.limit-line')).toMatch(/display: inline-grid; grid-template-columns: auto max-content minmax\(0, auto\); justify-content: start;/)
    expect(rule('.limit-line > .status-card-limit-tag')).toMatch(/grid-area: 1 \/ 2;/)
    const words = rule('.limit-line > .limit-line-words')
    expect(words).toMatch(/grid-area: 1 \/ 3;/)
    expect(words, 'words that say no time give way with an ellipsis').toMatch(/min-width: 0;[^}]*overflow: hidden; text-overflow: ellipsis;/)
  })

  it('a time\'s column is as wide as the time; the tag\'s goes down to its first letters, never to nothing', () => {
    expect(rule('.limit-line.limit-line-time')).toMatch(/grid-template-columns: auto minmax\(calc\(3ch \+ 12px\), auto\) max-content;/)
  })

  it('the line is never narrower than that, in each place it is drawn, and neither is the Needs you line around it', () => {
    for (const host of ['.status-card-reason', '.needs-line-text', '.todo-item-limit-pill']) {
      expect(rule(`${host}.limit-line.limit-line-time`), host).toMatch(/min-width: min-content;/)
    }
    expect(rule('.status-card-reason.status-card-needs-line:has(> .limit-line-time)')).toMatch(/min-width: min-content;/)
    // A one-line card caps its sentence at 45% with a rule just as specific: the floor stands after it.
    const sheet = css.find((f) => f.rel === 'styles/status-sections.css')!.src
    const cap = sheet.indexOf('.status-section-card:not(.status-card-two-line) > .status-card-reason {')
    expect(cap).toBeGreaterThan(-1)
    expect(sheet.indexOf('.status-card-reason.limit-line.limit-line-time'), 'the floor of a time line stands after the 45% cap it must beat').toBeGreaterThan(cap)
    // A new place a LimitLine is drawn in names its class here and in that rule.
    const hosts = sources.flatMap(({ src }) => [...src.matchAll(/<LimitLine\b[^>]*?className=(?:"([\w-]+)|\{`([\w-]+))/g)].map((m) => m[1] ?? m[2]))
    expect(hosts.sort()).toEqual(['needs-line-text', 'status-card-reason', 'todo-item-limit-pill'])
  })

  it('no other rule restyles the parts of a limit line', () => {
    const others = rules.filter((r) => /limit-line/.test(r.sel)).map((r) => `${r.rel}: ${r.sel}`)
    expect(others).toEqual([
      'styles/status-sections.css: .limit-line',
      'styles/status-sections.css: .status-card-reason.limit-line',
      'styles/status-sections.css: .needs-line-text.limit-line',
      'styles/status-sections.css: .limit-line > .status-card-limit-tag',
      'styles/status-sections.css: .limit-line > .limit-line-words',
      'styles/status-sections.css: .limit-line.limit-line-time',
      'styles/status-sections.css: .status-card-reason.limit-line.limit-line-time',
      'styles/status-sections.css: .needs-line-text.limit-line.limit-line-time',
      'styles/status-sections.css: .todo-item-limit-pill.limit-line.limit-line-time',
      'styles/status-sections.css: .status-card-reason.status-card-needs-line:has(> .limit-line-time)',
    ])
  })
})
