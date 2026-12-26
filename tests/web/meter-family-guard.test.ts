/**
 * A linear bar (how much of something is done or used: a download, a share of the whole, a
 * round's progress) is one look, the family's `wn-meter`: a 6 px track (`wn-meter-sm`: 4 px)
 * with round ends on `--bg-tertiary`, and one fill in the accent (`wn-meter-fill`). A bar's own
 * class keeps only its width and where it stands (styles/meter.css; standard.md, "Empty, loading and unavailable states").
 *
 * 2026-12-26, the UI audit: nine bars each drew a track of their own. Three used the hairline's
 * colour (`--border`) for it, one a pill's corner, and the board's Sort mode filled its bar with
 * a blue to green gradient where every other fill is the accent.
 *
 * What this reads (web/src; key-row-scan.ts): an element with nothing in it whose `style` sets
 * only a width in percent is a bar's part. Its parent must be a `wn-meter`; a lone part is the
 * family's fill. And the style sheets: the family rule's values, and that no class standing
 * beside `wn-meter` or `wn-meter-fill` sets a height, a corner or a colour of its own.
 *
 * A bar written inside a prop (a Settings row's `control`) is read too.
 *
 * What it cannot see: a bar whose width comes from a class, a CSS variable or a transform, and
 * the ring (the attachment's upload ring, the spinner) which is another family.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { className, elements, has, type El } from './key-row-scan'
import { walk, scanCss, type Decl } from './css-scan'
import { stripComments } from './source-text-scan'

const ROOT = join(__dirname, '..', '..')
const WEB = join(ROOT, 'web', 'src')

/** `<file>:<class>`: a part that is no family bar, and why. The list only gets shorter. */
const OWN_LOOK: Record<string, string> = {
  'web/src/components/common/FileCard.tsx:file-card-progress': "the 3 px strip along the bottom edge of a file card while it uploads: square, as wide as the card, part of the card's frame",
  'web/src/components/chat/camera/CameraDock.tsx:camera-progress': "the red line along the camera dock's bottom edge that grows while it records: a recording mark with no track",
}
/** `<file>:<class>`: a lone part that keeps a state's colour of its own, and why. */
const STATE_FILL: Record<string, string> = {
  'web/src/components/board/kanban/KanbanRollup.tsx:kanban-progress-fill': "the share of a team's tasks that are done: the board's green for done (--kc-green)",
}

/** An element's own attributes: a prop that holds JSX is emptied, so its words are not read as the element's. */
function ownAttrs(attrs: string): string {
  let out = ''
  let depth = 0
  let start = 0
  for (let i = 0; i < attrs.length; i++) {
    if (attrs[i] === '{') {
      if (depth === 0) { out += attrs.slice(start, i); start = i }
      depth++
    } else if (attrs[i] === '}' && depth > 0) {
      depth--
      if (depth === 0) { const group = attrs.slice(start, i + 1); out += /<[A-Za-z]/.test(group) ? '{}' : group; start = i + 1 }
    }
  }
  return out + attrs.slice(start)
}
const classOf = (el: El) => className(ownAttrs(el.attrs))
const firstClass = (el: El | null) => (el ? classOf(el).replace(/["'`{}]/g, ' ').trim().split(/\s+/)[0] ?? '' : '')

/** Every element, also the ones written inside a prop (`control={<span ... />}`), which the tree leaves in `attrs`. */
function allElements(src: string, firstLine = 1): El[] {
  const top = elements(src)
  for (const el of top) el.line += firstLine - 1
  return [...top, ...top.flatMap((el) => (el.attrs.includes('<') ? allElements(el.attrs, el.line) : []))]
}

/** Whether the element's `style` sets a width in percent and nothing else. */
function onlyPercentWidth(el: El): boolean {
  let flat = ownAttrs(el.attrs)
  for (let n = 0; n < 6 && /\$\{[^{}]*\}/.test(flat); n++) flat = flat.replace(/\$\{[^{}]*\}/g, 'X')
  for (let n = 0; n < 6 && /\([^()]+\)/.test(flat); n++) flat = flat.replace(/\([^()]+\)/g, '()')
  return /\bstyle=\{(?:[^{}]*\?[^{}]*:\s*)?\{\s*width:\s*(?:`[^`]*%`|pct\(\))\s*,?\s*\}\s*\}/.test(flat)
}

export function meterFaults(source: string): { line: number; cls: string; why: string }[] {
  // The scan's offsets are those of the source with its comments blanked: read the same text.
  const src = stripComments(source)
  const out: { line: number; cls: string; why: string }[] = []
  for (const el of allElements(src)) {
    if (el.kids.length > 0 || !onlyPercentWidth(el)) continue
    const parent = el.parent
    if (!parent || !has(classOf(parent), 'wn-meter')) {
      out.push({ line: el.line, cls: firstClass(el) || firstClass(parent), why: 'a bar part outside a wn-meter' })
      continue
    }
    const parts = parent.kids.filter((k) => k.kids.length === 0 && onlyPercentWidth(k))
    if (parts.length === 1 && !has(classOf(el), 'wn-meter-fill')) out.push({ line: el.line, cls: firstClass(el), why: 'a lone fill that is not wn-meter-fill' })
  }
  return out
}

const decls: Decl[] = walk(WEB, ['.css']).flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
function declared(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const d of decls) if (d.atRules.length === 0 && d.selectors.includes(selector)) out[d.prop] = d.value
  return out
}

const files = keyFiles(['.tsx']).filter((f) => !/\.test\.|\.spec\./.test(f) && relative(ROOT, f).startsWith('web/src/'))

describe('a linear bar is the family meter', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    const fill = '<span className="my-fill" style={{ width: `${pct}%` }} />'
    expect(meterFaults(`<span className="my-track">${fill}</span>`).map((f) => f.cls)).toEqual(['my-fill'])
    expect(meterFaults(`<span className="my-track wn-meter">${fill}</span>`).map((f) => f.why)).toEqual(['a lone fill that is not wn-meter-fill'])
    expect(meterFaults('<span className="my-track wn-meter"><span className="my-fill wn-meter-fill" style={{ width: `${pct}%` }} /></span>')).toEqual([])
    // The Sort mode's bar as it was: a bare <i> in a class of its own (a part with no class is named by its parent's).
    expect(meterFaults('<div className="quick-sort-progress" aria-hidden="true"><i style={{ width: `${total ? Math.round(decided / total * 100) : 0}%` }} /></div>').map((f) => f.cls)).toEqual(['quick-sort-progress'])
    // A bar of several states colours its own parts; a width behind a condition is still a width.
    expect(meterFaults('<span className="my-meter wn-meter wn-meter-sm"><span className="my-done" style={{ width: pct(a) }} /><span className="my-failed" style={{ width: pct(b) }} /></span>')).toEqual([])
    expect(meterFaults('<span className="my-track"><span className="my-fill" style={unknown ? undefined : { width: `${value}%` }} /></span>').map((f) => f.cls)).toEqual(['my-fill'])
    // A bar written inside a prop of a row.
    expect(meterFaults('<SettingsRow label="Download" control={<span className="my-track"><span className="my-fill" style={{ width: `${pct ?? 0}%` }} /></span>} />').map((f) => f.cls)).toEqual(['my-fill'])
    expect(meterFaults('<SettingsRow label="Download" control={<span className="my-track wn-meter"><span className="my-fill wn-meter-fill" style={{ width: `${pct ?? 0}%` }} /></span>} />')).toEqual([])
    // A box placed by more than a width, a width in pixels, an element that holds something: no bar part.
    expect(meterFaults('<div className="my-box" style={{ left: pct(x), width: pct(w) }} />')).toEqual([])
    expect(meterFaults('<div className="my-col" style={{ width: `${w}px` }} />')).toEqual([])
    expect(meterFaults('<div className="my-pane" style={{ width: `${w}%` }}><p>Words</p></div>')).toEqual([])
  })

  it('no bar in web/src draws a track or a fill of its own', () => {
    expect(files.length, 'the scan sees the screens it guards').toBeGreaterThan(400)
    const hits: string[] = []
    const used = new Set<string>()
    const meters: string[] = []
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (!/width:/.test(src)) continue
      const name = relative(ROOT, f)
      if (allElements(src).some((el) => has(classOf(el), 'wn-meter'))) meters.push(name)
      for (const h of meterFaults(src)) {
        const key = `${name}:${h.cls}`
        if (key in OWN_LOOK || (h.why.startsWith('a lone fill') && key in STATE_FILL)) used.add(key)
        else hits.push(`${name}:${h.line}: <${h.cls}> ${h.why}`)
      }
    }
    expect(meters.length, `the scan sees the files that draw a bar: ${meters.join(', ')}`).toBeGreaterThanOrEqual(10)
    expect(hits, 'a linear bar is wn-meter with a wn-meter-fill (styles/meter.css)').toEqual([])
    expect([...Object.keys(OWN_LOOK), ...Object.keys(STATE_FILL)].filter((k) => !used.has(k)), 'an entry that no longer matches goes').toEqual([])
  })

  it('the family rule holds the look', () => {
    expect(declared('.wn-meter')).toMatchObject({ height: '6px', overflow: 'hidden', 'border-radius': 'var(--radius-full)', background: 'var(--bg-tertiary)' })
    expect(declared('.wn-meter-sm')).toEqual({ height: '4px' })
    expect(declared('.wn-meter-fill')).toMatchObject({ height: '100%', 'border-radius': 'inherit', background: 'var(--accent)' })
    expect(readFileSync(join(WEB, 'styles/global-styles.ts'), 'utf8'), 'every view loads the family sheet').toContain("import './meter.css';")
  })

  it('a class beside the family class only places its bar', () => {
    const beside = new Set<string>()
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (!src.includes('wn-meter')) continue
      for (const el of allElements(src)) {
        const cls = classOf(el)
        if (!has(cls, 'wn-meter') && !has(cls, 'wn-meter-fill')) continue
        for (const c of cls.replace(/["'`{}]/g, ' ').trim().split(/\s+/)) if (/^[a-z][\w-]*$/.test(c) && !c.startsWith('wn-meter')) beside.add(c)
      }
    }
    expect(beside.size, 'the scan sees the places').toBeGreaterThanOrEqual(8)
    const hits: string[] = []
    for (const d of decls) {
      if (!/^(height|min-height|border-radius|background(-color|-image)?|overflow)$/.test(d.prop)) continue
      for (const s of d.selectors) {
        const last = /\.([\w-]+)$/.exec(s)?.[1]
        if (last && beside.has(last)) hits.push(`${d.file}:${d.line}: ${s} sets ${d.prop}`)
      }
    }
    expect(hits, 'the track and the fill are drawn by the family rule alone').toEqual([])
  })
})
