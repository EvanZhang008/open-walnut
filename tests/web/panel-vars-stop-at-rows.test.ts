/**
 * A session panel's layout variables stop at the rows of its chat and of its Threads view
 * (web/src/styles/globals.css, the rule on `.session-history > *, .threads-only-view > *,
 * .session-panel-diff-col`: a view beside the chat takes none of them either).
 *
 * An inherited custom property that changes on an element makes every element under it compute its
 * style again, whatever reads it. The panel sets its variables on itself and on the boxes around the
 * timeline: from `:has()` rules (a notice above the split that comes or goes), from script (the
 * header's and the composer's measured heights, the strip above the timeline). 2026-12-15, five
 * heavy chats on Home: a host that went down and came back put its notice in and out of each panel,
 * and each time Chrome restyled 79,000 elements in one task, 1.2 to 1.6 s of CPU, which the next key
 * paid (tests/e2e/browser/background-reread-typing.spec.ts, Chrome's invalidation trace).
 *
 * So: every such variable is pinned at the rows, and nothing under the rows reads one.
 *
 * The composer's height goes further: it is not inherited at all, and is written on the panel body
 * and its timeline alone (useHeightVar's `readers`), so a rule on any other box reads 0px.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve(__dirname, '../../web/src')

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(full, ext))
    else if (ext.test(e.name)) out.push(full)
  }
  return out
}

interface Rule { file: string; selector: string; body: string }
function rules(): Rule[] {
  const out: Rule[] = []
  for (const file of files(WEB, /\.css$/)) {
    const css = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of css.matchAll(/([^{}@;]+)\{([^{}]*)\}/g)) out.push({ file: path.relative(WEB, file), selector: m[1]!.replace(/\s+/g, ' ').trim(), body: m[2]! })
  }
  return out
}

/** Split a selector list at commas outside parentheses. */
function parts(selector: string): string[] {
  const out: string[] = []
  let depth = 0, cur = ''
  for (const c of selector) {
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += c
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const ROWS = '.session-history > *, .threads-only-view > *, .session-panel-diff-col'
const all = rules()
const pin = all.find((r) => r.selector === ROWS)
const pinned = new Map([...(pin?.body ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
/** Theme tokens: set once on the page's root, never per panel. */
const rootLevel = (sel: string) => parts(sel).every((p) => /^(:root|html(\[[^\]]+\])?)$/.test(p))

/** A rule reads a pinned variable. */
const reads = new RegExp(`var\\((?:${[...pinned.keys()].join('|')})\\b`)
/** A selector that goes below the rows' parent. */
const under = /\.(?:session-history|threads-only-view|session-panel-diff-col)(?![\w-])[^\s>+~,]*\s*(?:>\s*|\s+)(?![+~])\S/
/** The panel's own boxes, around and above the rows. */
const BOXES = /^(?:\.session-history|\.session-panel-body|\.session-panel-split|\.session-panel-chat-col|\.session-action-panel|\.session-error-banner|\.session-reader-pane|\.session-reader-divider|\.session-top|\.thread-stack|\.tree-path-bar|\.threads-only-view|\.threads-search-row)(?![\w-])/
/** A selector's subject: its last compound. */
function subject(sel: string): string {
  let depth = 0, last = 0
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i]!
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (depth === 0 && /[\s>+~]/.test(c)) last = i + 1
  }
  return sel.slice(last)
}
/** A direct child of the panel body other than its history (the strip above the timeline). */
const bodyChild = (sel: string) => /\.session-panel-body(?::where\(\[data-kept\]\))? > /.test(sel) && !subject(sel).replace(/:not\([^)]*\)/g, '').includes('.session-history')

/**
 * Every rule that reads a pinned variable styles one of the panel's own boxes (its subject), never
 * a row or anything in one: a row would read `initial` there, and a reader below the rows is the
 * restyle coming back.
 */
function readersUnderRows(rs: Rule[]): string[] {
  return rs.filter((r) => reads.test(r.body)).flatMap((r) => parts(r.selector)
    .filter((p) => under.test(p) || !(BOXES.test(subject(p).replace(/^:where\((.*)\)$/, '$1')) || bodyChild(p)))
    .map((p) => `${r.file}: ${p}`))
}

/** Every selector that reads the composer's height on a box that is not given it: neither the panel body nor the timeline in it. */
function composerHeightElsewhere(rs: Rule[]): string[] {
  return rs.filter((r) => /var\(\s*--sp-composer-h\b/.test(r.body)).flatMap((r) => parts(r.selector)
    .filter((p) => {
      const box = subject(p)
      if (box.includes('::')) return true
      return !(/^\.session-panel-body(?![\w-])/.test(box) || (/^\.session-history(?![\w-])/.test(box) && /\.session-panel-body(?![\w-])\S*[\s>]/.test(p)))
    })
    .map((p) => `${r.file}: ${p}`))
}

describe("a panel's layout variables stop at the rows", () => {
  it('the rows rule is there', () => {
    expect(pin, `globals.css keeps the rule on ${ROWS}`).toBeTruthy()
  })

  it('pins every --sp- variable a panel sets in CSS', () => {
    const set = new Set<string>()
    for (const r of all) {
      if (r === pin || rootLevel(r.selector)) continue
      for (const m of r.body.matchAll(/(--sp-[\w-]+)\s*:/g)) set.add(m[1]!)
    }
    expect(set.size).toBeGreaterThan(3)
    for (const name of set) expect(pinned.get(name), `${name} is set on a panel's boxes: pin it in the rows rule`).toBe('initial')
  })

  it('pins every --sp- variable script sets on a panel', () => {
    const set = new Set<string>()
    for (const file of files(WEB, /\.tsx?$/)) {
      const src = fs.readFileSync(file, 'utf8')
      for (const m of src.matchAll(/(?:useHeightVar\([^,]+,|setProperty\()\s*'(--sp-[\w-]+)'/g)) set.add(m[1]!)
    }
    expect([...set].sort()).toEqual(expect.arrayContaining(['--sp-composer-h', '--sp-header-h', '--sp-top-h']))
    for (const name of set) expect(pinned.get(name), `${name} is set from script: pin it in the rows rule`).toBe('initial')
  })

  it("gives the code head's cover a height that reads no variable", () => {
    const covers = all.filter((r) => /--md-code-stick-cover\s*:/.test(r.body))
    expect(covers.map((r) => r.selector)).toEqual(['.session-panel-body .session-history > *'])
    expect(covers[0]!.body).toMatch(/--md-code-stick-cover\s*:\s*[\d.]+(px|vh)\s*;/)
  })

  it('nothing under the rows reads a panel variable', () => {
    expect(all.filter((r) => r !== pin && reads.test(r.body)).length).toBeGreaterThan(5)
    expect(readersUnderRows(all.filter((r) => r !== pin))).toEqual([])
  })

  it("reads the composer's height only on the two boxes it is written on", () => {
    expect(all.filter((r) => /var\(\s*--sp-composer-h\b/.test(r.body)).length).toBeGreaterThan(2)
    expect(composerHeightElsewhere(all), "not inherited: on this box it is 0px. Add the box to the readers in SessionPanel.tsx (useHeightVar) and here").toEqual([])
    const rule = (selector: string): Rule => ({ file: 'x.css', selector, body: 'bottom: calc(8px + var(--sp-composer-h));' })
    const elsewhere = ['.session-panel', '.session-panel-chat-col', '.session-panel-body > .new-messages', '.session-panel-body .session-history::-webkit-scrollbar-track', '.tree-split-left-body .session-history', '.session-panel-body-edge']
    expect(composerHeightElsewhere(elsewhere.map(rule))).toEqual(elsewhere.map((s) => `x.css: ${s}`))
    expect(composerHeightElsewhere(['.session-panel.is-glass-chat .session-panel-body', '.session-panel-body:has(> .session-history-empty)', '.session-panel-body > .session-history', '.session-panel-body .session-history:not(.is-empty)'].map(rule))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const rule = (selector: string): Rule => ({ file: 'x.css', selector, body: 'top: var(--sp-header-h);' })
    expect(readersUnderRows([rule('.session-msg'), rule('.session-panel-body .md-code-head'), rule('.session-history > .session-msg'), rule('.session-panel-diff-col .org-thread'), rule('.session-panel-diff-col')]))
      .toEqual(['x.css: .session-msg', 'x.css: .session-panel-body .md-code-head', 'x.css: .session-history > .session-msg', 'x.css: .session-panel-diff-col .org-thread', 'x.css: .session-panel-diff-col'])
    expect(readersUnderRows([rule('.session-panel-body .session-history'), rule('.session-panel-body > :first-child:not(.session-history)')])).toEqual([])
  })
})
