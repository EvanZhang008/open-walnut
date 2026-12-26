/**
 * A key that creates something draws a plus and says what it does: "New agent", "Add host"
 * (standard.md, "Page heads": the New key). Never the bare name of the thing ("Task").
 *
 * 2026-12-26, the UI audit: of the keys that draw a plus beside words, every one said "New ..."
 * or "Add ..." but the Tasks page's main key, which said "Task" (its own tooltip said "New task").
 *
 * What this reads (web/src; key-row-scan.ts): every `<button>`, `<a>`, `Link`, `NewKey` and
 * `SettingsButton` that draws `ICON_PLUS` itself (not through a key nested in it). Its written
 * words (a `NewKey`'s `label`) must start with "New " or "Add ". A key with no written words
 * (an icon alone, a label from a prop) is not read.
 *
 * What it cannot see: a create key that draws no plus, words that come from an expression, and
 * whether the words after "New" or "Add" name the right thing.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { elements, type El } from './key-row-scan'
import { stripComments } from './source-text-scan'

const ROOT = join(__dirname, '..', '..')
const KEYS = new Set(['button', 'a', 'Link', 'NewKey', 'SettingsButton'])

/** `<file>: <why>` for a key with a plus that is not a create key. The list only gets shorter. */
const NOT_A_CREATE_KEY: Record<string, string> = {
  'web/src/components/org/ThreadTaskChips.tsx': 'the thread card\'s "Task" key opens the picker that attaches or drops a task (a menu key with a caret); it makes nothing',
  'web/src/components/tasks/TeamMenuItems.tsx': 'the team menu\'s "Adopt a worker…" row takes a task that exists into the team; it makes nothing',
}

/** The written words of an element: its text with every `{...}` and tag taken out. */
function written(src: string, el: El): string {
  let s = src.slice(el.innerStart, el.innerEnd < 0 ? el.innerStart : el.innerEnd)
  for (let n = 0; n < 6 && /\{[^{}]*\}/.test(s); n++) s = s.replace(/\{[^{}]*\}/g, ' ')
  return s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

export function createKeyFaults(source: string): { line: number; words: string }[] {
  const src = stripComments(source)
  const out: { line: number; words: string }[] = []
  for (const el of elements(src)) {
    if (!KEYS.has(el.name)) continue
    if (el.name === 'NewKey') {
      const label = el.attrs.match(/\blabel=(?:"([^"]*)"|'([^']*)')/)
      const words = label?.[1] ?? label?.[2]
      if (words !== undefined && !/^(New|Add) \S/.test(words)) out.push({ line: el.line, words })
      continue
    }
    if (el.innerEnd < 0) continue
    // The plus is this key's own: not one drawn by a key nested in it.
    let inner = src.slice(el.innerStart, el.innerEnd)
    for (const k of el.kids.flatMap(function all(e: El): El[] { return [e, ...e.kids.flatMap(all)] })) {
      if (KEYS.has(k.name) && k.innerEnd > 0) inner = inner.replace(src.slice(k.innerStart, k.innerEnd), '')
    }
    if (!/\bICON_PLUS\b/.test(inner)) continue
    const words = written(src, el)
    if (words && /[A-Za-z]{2,}/.test(words) && !/^(New|Add) \S/.test(words)) out.push({ line: el.line, words })
  }
  return out
}

describe('a key that creates something says New or Add', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    expect(createKeyFaults('<button className="btn btn-primary">{ICON_PLUS}<span>Task</span></button>').map((f) => f.words)).toEqual(['Task'])
    // The Tasks page's key as it was written.
    expect(createKeyFaults('<button type="button" className="btn btn-sm btn-primary tp-newtask-btn" data-fit-button="2" aria-label="New task" onClick={() => setShowForm(true)}>\n  <span className="header-fit-icon" aria-hidden="true">{ICON_PLUS}</span><span data-fit-label="">Task</span>\n</button>').map((f) => f.words)).toEqual(['Task'])
    expect(createKeyFaults('<button className="btn btn-primary"><span aria-hidden="true">{ICON_PLUS}</span><span data-fit-label="">New task</span></button>')).toEqual([])
    expect(createKeyFaults('<button className="btn">{ICON_PLUS} Add host</button>')).toEqual([])
    expect(createKeyFaults('<NewKey label="Agent" onClick={open} />').map((f) => f.words)).toEqual(['Agent'])
    expect(createKeyFaults('<NewKey label="New agent" onClick={open} />')).toEqual([])
    // An icon alone, words from a prop, and a key that draws no plus are not read.
    expect(createKeyFaults('<button className="btn btn-icon" aria-label="New terminal">{ICON_PLUS}</button>')).toEqual([])
    expect(createKeyFaults('<button className="btn">{ICONS.ICON_PLUS}<span>{label}</span></button>')).toEqual([])
    expect(createKeyFaults('<button className="btn">Task</button>')).toEqual([])
  })

  it('every key in web/src that draws a plus beside words says New or Add', () => {
    const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f) && relative(ROOT, f).startsWith('web/src/'))
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const hits: string[] = []
    const used = new Set<string>()
    let read = 0
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (!/ICON_PLUS|<NewKey/.test(src)) continue
      read++
      const name = relative(ROOT, f)
      for (const h of createKeyFaults(src)) {
        if (name in NOT_A_CREATE_KEY) used.add(name)
        else hits.push(`${name}:${h.line}: a key with a plus says "${h.words}"`)
      }
    }
    expect(read, 'the scan sees the files that draw a plus').toBeGreaterThan(15)
    expect(hits, 'a create key says "New ..." or "Add ..." (standard.md, Page heads)').toEqual([])
    expect(Object.keys(NOT_A_CREATE_KEY).filter((k) => !used.has(k)), 'an entry that no longer matches goes').toEqual([])
  })
})
