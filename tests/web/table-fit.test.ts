/**
 * The columns a Settings table renders follow the width of its pane (web/src/components/settings/table-fit.ts).
 *
 * 2026-12-10, the UI audit at 390 px: Real Use hid its columns by CSS while a spanning row still counted them, so a
 * fixed-layout table kept their room and the name column was 28 px wide. The fit is now one measured fact, and a
 * column that does not fit is not rendered.
 *
 * The class, guarded two ways:
 *  - rendered: at every fit, a cell that spans a table spans exactly the columns its head has;
 *  - in the stylesheets: no rule hides a table cell of a file that has a spanning cell (a table with none may still
 *    hide a cell by CSS: its hidden column has no room to keep).
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createElement as h, type ReactElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { FIT_SMALL_UP_TO, FIT_WIDE_OVER, columnFits, tableFit, type TableFit } from '../../web/src/components/settings/table-fit.js'
import type { UsageKind, UsageRow } from '../../web/src/api/usage-watch.js'
import type { AlarmRow } from '../../web/src/api/health-monitor.js'

// The measured width of a table's box, set by each case (the hook reads a ResizeObserver, which a static render has not).
const box = vi.hoisted(() => ({ width: 0 }))
vi.mock('@/hooks/useElementWidth', () => ({ useElementWidth: () => box.width }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ToolsBlock, RequestsBlock, PageErrorsBlock } = await import('../../web/src/components/settings/sections/RealUseTables.js')
const { AlarmTable, AlarmRows } = await import('../../web/src/components/settings/sections/HealthMonitorSection.js')
const { ROWS_SHOWN } = await import('../../web/src/components/settings/sections/real-use-model.js')

const ROOT = join(__dirname, '..', '..')
const WEB = join(ROOT, 'web', 'src')
const FITS: TableFit[] = ['wide', 'mid', 'small']
const render = (el: ReactElement) => renderToStaticMarkup(h(MemoryRouter, null, el))
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length
const spans = (html: string) => [...html.matchAll(/colSpan="(\d+)"/gi)].map((m) => Number(m[1]))
const headCells = (html: string) => count(html.slice(html.indexOf('<thead'), html.indexOf('</thead>')), /<th[\s>]/g)

describe('the fit of a Settings table', () => {
  it('names the pane by its width, and an unmeasured pane drops nothing', () => {
    expect(tableFit(0)).toBe('wide')
    expect(tableFit(-1)).toBe('wide')
    expect(tableFit(1200)).toBe('wide')
    expect(tableFit(FIT_WIDE_OVER + 1)).toBe('wide')
    expect(tableFit(FIT_WIDE_OVER)).toBe('mid')
    expect(tableFit(FIT_SMALL_UP_TO + 1)).toBe('mid')
    expect(tableFit(FIT_SMALL_UP_TO)).toBe('small')
    expect(tableFit(320)).toBe('small')
  })

  it('shows a column only where it fits', () => {
    for (const fit of FITS) expect(columnFits(undefined, fit)).toBe(true)
    expect(columnFits('wide', 'wide')).toBe(true)
    expect(columnFits('wide', 'mid')).toBe(false)
    expect(columnFits('wide', 'small')).toBe(false)
    expect(columnFits('mid', 'wide')).toBe(true)
    expect(columnFits('mid', 'mid')).toBe(true)
    expect(columnFits('mid', 'small')).toBe(false)
  })
})

const usageRow = (kind: UsageKind, name: string): UsageRow => ({
  kind, name, calls: 12, fails: 1, refused: 2, badArgs: 3, errors: 1, timeouts: 0, unreachable: 0, cut: 1, overLimit: 4, spilled: 0, over10k: 0,
  sizeP50: 900, sizeP95: 4200, largest: 31000, slow: 1, serverErrors: 1, msP95: 800, codes: {}, series: [{ at: 1, uses: 3, bad: 1 }, { at: 2, uses: 9, bad: 0 }], alarm: null,
})
const BLOCKS = [
  { name: 'Tools', kind: 'op' as const, block: ToolsBlock, shown: { wide: 11, mid: 7, small: 4 } },
  { name: 'Requests', kind: 'http' as const, block: RequestsBlock, shown: { wide: 7, mid: 7, small: 4 } },
  { name: 'Page errors', kind: 'page' as const, block: PageErrorsBlock, shown: { wide: 4, mid: 4, small: 3 } },
]

describe('a cell that spans a table spans the columns rendered: Real Use', () => {
  for (const { name, kind, block, shown } of BLOCKS) for (const fit of FITS) {
    it(`${name}, a ${fit} pane: ${shown[fit]} columns, with no rows and with more rows than it shows`, () => {
      const empty = render(h(block, { rows: [], range: '7d', now: 10, fit }))
      expect(headCells(empty)).toBe(shown[fit])
      expect(spans(empty), 'the empty state').toEqual([shown[fit]])

      const rows = Array.from({ length: ROWS_SHOWN + 2 }, (_, i) => usageRow(kind, `${kind}_row_${i}`))
      const full = render(h(block, { rows, range: '7d', now: 10, fit }))
      expect(headCells(full)).toBe(shown[fit])
      expect(spans(full), '"Show all"').toEqual([shown[fit]])
      // Every row has a cell under every head, and no more.
      const body = full.slice(full.indexOf('<tbody'))
      expect(count(body, /<td[\s>]/g)).toBe(ROWS_SHOWN * shown[fit] + 1)
    })
  }
})

const alarm: AlarmRow = {
  id: 'disk:root', defId: 'disk', title: 'Disk space on the leader', description: '', state: 'ALARM', since: 1, value: 96, unit: '%', condition: '> 90 %',
  spark: [10, 50, 96], actions: [{ at: 5, kind: 'fix_task', detail: 'filed a fix task' } as AlarmRow['actions'][number]], held: false,
}

describe('a cell that spans a table spans the columns rendered: Walnut Health', () => {
  for (const [width, fit, cols] of [[400, 'small', 3], [700, 'mid', 5], [1000, 'wide', 5], [0, 'wide', 5]] as const) {
    it(`a box ${width} px wide: ${cols} columns, and the opened row spans them`, () => {
      box.width = width
      const table = render(h(AlarmTable, { alarms: [alarm], now: 10, onChanged: () => {} }))
      expect(table).toContain(`data-fit="${fit}"`)
      expect(headCells(table)).toBe(cols)
      const small = fit === 'small'
      const opened = render(h('table', null, h('tbody', null, h(AlarmRows, { row: alarm, now: 10, small, open: true, onToggle: () => {}, onChanged: () => {} }))))
      expect(spans(opened)).toEqual([cols])
      expect(count(opened.slice(0, opened.indexOf('health-detail-row')), /<td[\s>]/g), 'the cells of the row itself').toBe(cols)
      // What the small pane leaves out of the row is in the opened row.
      expect(opened.includes('health-small-facts')).toBe(small)
    })
  }
})

// ── The stylesheets ──

function walk(dir: string, ext: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(dir, e.name), ext, out)
    else if (e.name.endsWith(ext)) out.push(join(dir, e.name))
  }
  return out
}

/** The class names a file puts on a table cell: on a `<th>` or `<td>` itself, or in a column list's `cls`. */
function cellClasses(src: string): string[] {
  const texts = [
    ...[...src.matchAll(/<t[hd]\b[^>]*?className=(?:"([^"]*)"|\{([^}]*(?:\$\{[^}]*\}[^}]*)*)\})/g)].map((m) => m[1] ?? m[2] ?? ''),
    ...[...src.matchAll(/\bcls:\s*(['"`])(.*?)\1/g)].map((m) => m[2]),
  ]
  return [...new Set(texts.flatMap((t) => t.match(/[a-z][\w-]{2,}/g) ?? []))]
}

/** Every rule of a stylesheet that sets `display: none`, as its selector (rules inside @container or @media too). */
function hidingSelectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: string[] = []
  const stack: Array<{ prelude: string; own: string }> = [{ prelude: '', own: '' }]
  for (const ch of text) {
    const top = stack[stack.length - 1]
    if (ch === '{') {
      const cut = top.own.lastIndexOf(';') + 1
      stack.push({ prelude: top.own.slice(cut).trim(), own: '' })
      top.own = top.own.slice(0, cut)
    } else if (ch === '}' && stack.length > 1) {
      const done = stack.pop()!
      if (!done.prelude.startsWith('@') && /(?:^|;)\s*display\s*:\s*none\b/.test(done.own)) out.push(done.prelude.replace(/\s+/g, ' '))
      stack[stack.length - 1].own += ';'
    } else top.own += ch
  }
  return out
}

/** The last compound of each selector in a list: the element the rule is about. */
function subjects(selector: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth++
    if (ch === ')' || ch === ']') depth--
    if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch
  }
  parts.push(cur)
  return parts.map((p) => {
    let d = 0
    let last = ''
    for (const ch of p.trim()) {
      if (ch === '(' || ch === '[') d++
      if (ch === ')' || ch === ']') d--
      if (d === 0 && /[\s>+~]/.test(ch)) last = ''
      else last += ch
    }
    return last
  })
}

const isCellTag = (subject: string) => /(?:^|[(,\s])(?:th|td|col)(?![\w-])/.test(subject)

describe('no stylesheet hides a cell of a table that has a spanning cell', () => {
  const tableFiles = walk(WEB, '.tsx').map((f) => ({ file: relative(ROOT, f), src: readFileSync(f, 'utf8') })).filter((f) => /<table\b/.test(f.src))
  const owners = new Map<string, Array<{ file: string; spans: boolean }>>()
  for (const f of tableFiles) for (const cls of cellClasses(f.src)) owners.set(cls, [...(owners.get(cls) ?? []), { file: f.file, spans: /\bcolSpan\b/.test(f.src) }])
  const hidden = walk(WEB, '.css').flatMap((f) => hidingSelectors(readFileSync(f, 'utf8')).flatMap((selector) => subjects(selector).map((subject) => ({ css: relative(ROOT, f), selector, subject }))))

  it('reads the rules: a selector list, a rule inside @container, the element a rule is about', () => {
    expect(hidingSelectors('@container x (max-width: 9px) { .a .b, td.c { color: red; display: none; } .d { display: flex; } }\n.e { display:none }')).toEqual(['.a .b, td.c', '.e'])
    expect(subjects('.a .b, td.c > .d:is(.x, .y), table :is(th, td)')).toEqual(['.b', '.d:is(.x, .y)', ':is(th, td)'])
    expect(isCellTag(':is(th, td)')).toBe(true)
    expect(isCellTag('td.c')).toBe(true)
    expect(isCellTag('.health-td')).toBe(false)
    expect(cellClasses('<th className="num usage-bd-req">x</th><td className={`a-b ${on ? \'c-d\' : \'\'}`}/> cls: \'ru-num ru-w-cut\'')).toEqual(['num', 'usage-bd-req', 'a-b', 'c-d', 'ru-num', 'ru-w-cut'])
  })

  it('the scan sees the tables and the one that hides cells by CSS (it has no spanning cell)', () => {
    expect(tableFiles.length).toBeGreaterThan(8)
    expect(owners.get('usage-bd-req')).toContainEqual({ file: 'web/src/components/usage/UsageBreakdownCard.tsx', spans: false })
    expect(hidden.some((r) => r.subject.includes('.usage-bd-req'))).toBe(true)
  })

  it('a cell tag is never hidden, and a cell class only in a table with no spanning cell', () => {
    const bad: string[] = []
    for (const r of hidden) {
      if (isCellTag(r.subject)) bad.push(`${r.css}: "${r.selector}" hides a table cell by its tag`)
      for (const cls of r.subject.match(/\.[\w-]+/g) ?? []) {
        const spanning = (owners.get(cls.slice(1)) ?? []).filter((o) => o.spans)
        if (spanning.length) bad.push(`${r.css}: "${r.selector}" hides the cell ${cls} of ${spanning.map((o) => o.file).join(', ')}, which has a spanning cell`)
      }
    }
    expect(bad, 'a hidden cell keeps its column\'s room under a cell that spans the table: render the columns by the fit (web/src/components/settings/table-fit.ts)').toEqual([])
  })
})
