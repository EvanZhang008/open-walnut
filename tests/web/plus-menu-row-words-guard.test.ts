/**
 * A row of the composer's "+" menu is its icon and its name, plus a value the control itself
 * reports (a side chat's unread count). It carries no words about what a press does
 * (2026-11-30, the user, striking "switch to markdown" out of the Reply style row: "remove").
 * The shared rule is the Picked row of standard.md ("Choice controls"): a row that flips between
 * two values names the current one only.
 *
 * This reads every web component that draws a "+" menu row and fails when:
 *   - a value slot (`chat-plus-menu-control-value`) holds anything but one value read from the
 *     control (words written in the component, a ternary of two phrases), or
 *   - a row gets a hint slot (`chat-plus-menu-hint`) that is not listed below with why.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIR = 'web/src/components'
const VALUE = 'chat-plus-menu-control-value'
const HINT = 'chat-plus-menu-hint'

/** Hint slots that stay: each line says what the hint tells that the row's name cannot. */
const ALLOWED_HINTS: Record<string, RegExp[]> = {
  // Shown only on a row that is off: the reason it cannot be pressed now.
  'web/src/components/chat/PlusMenuActionRows.tsx': [/\{disabled && action\.disabledHint && <span className="chat-plus-menu-hint">/],
  // Touch devices only: a press leaves the page for the phone's own camera app when the page
  // cannot open the camera itself.
  'web/src/components/chat/camera/ComposerCamera.tsx': [/<span className="chat-plus-menu-hint" style=\{\{ color: 'var\(--fg-muted\)' \}\}>\{hint\}<\/span>/],
}

function tsxFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...tsxFiles(rel))
    else if (e.name.endsWith('.tsx')) out.push(rel)
  }
  return out
}

/** What is wrong with the value and hint slots of one source text; empty when nothing is. */
export function rowWordProblems(file: string, src: string): string[] {
  const problems: string[] = []
  const slots = [...src.matchAll(new RegExp(`<span className="${VALUE}">([\\s\\S]*?)</span>`, 'g'))]
  for (const m of slots) {
    // One value read from the control: `{label}`, `{row.count}`. No quotes, no ternary, no words.
    if (!/^\{[A-Za-z_$][\w.$]*\}$/.test(m[1].trim())) problems.push(`${file}: a value slot holds words of its own: ${m[1].trim().slice(0, 90)}`)
  }
  // A slot written another way (a template class, extra attributes) is one this guard cannot read.
  const named = src.split(VALUE).length - 1
  if (named !== slots.length) problems.push(`${file}: ${named - slots.length} value slot(s) not written as <span className="${VALUE}">{value}</span>`)
  const allowed = ALLOWED_HINTS[file] ?? []
  for (const line of src.split('\n')) {
    if (!line.includes(HINT)) continue
    if (!allowed.some((re) => re.test(line))) problems.push(`${file}: a "+" menu row has a hint not listed in ALLOWED_HINTS: ${line.trim().slice(0, 110)}`)
  }
  return problems
}

describe('"+" menu rows carry no words about what a press does', () => {
  const files = tsxFiles(DIR).filter((f) => {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
    return src.includes(VALUE) || src.includes(HINT)
  })

  it('reads the files that draw the rows', () => {
    expect(files).toContain('web/src/components/chat/ChatInput.tsx')
    expect(files).toContain('web/src/components/chat/PlusMenuActionRows.tsx')
  })

  it('every value slot holds one value from the control, and every hint is a listed one', () => {
    const problems = files.flatMap((f) => rowWordProblems(f, fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(problems).toEqual([])
  })

  it('every listed hint still exists', () => {
    for (const [file, patterns] of Object.entries(ALLOWED_HINTS)) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
      for (const re of patterns) expect(src.split('\n').some((l) => re.test(l)), `${file}: ${re}`).toBe(true)
    }
  })

  it('fails on the line the user struck out, and on a new hint', () => {
    const struck = `{label && id === 'output' && <span className="${VALUE}">{label === 'rich' ? 'switch to markdown' : 'switch to rich'}</span>}`
    expect(rowWordProblems('x.tsx', struck)).toHaveLength(1)
    expect(rowWordProblems('x.tsx', `<span className="${VALUE}">press to flip</span>`)).toHaveLength(1)
    expect(rowWordProblems('x.tsx', `<span className={\`${VALUE} wide\`}>{label}</span>`)).toHaveLength(1)
    expect(rowWordProblems('x.tsx', `<span className="${HINT}">opens a picker</span>`)).toHaveLength(1)
    expect(rowWordProblems('x.tsx', `<span className="${VALUE}">{label}</span>`)).toEqual([])
  })
})
