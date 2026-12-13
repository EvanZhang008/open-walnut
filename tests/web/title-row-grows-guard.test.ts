/**
 * A row grows with its title (standard.md, "Text that does not fit"; web/src/styles/text-fit.css).
 *
 * 2026-12-13, Home's Recent tab in a narrow panel: titles wrapped onto two and three lines and
 * each row stayed 27 px tall, so a row's second line was drawn over the row under it and the whole
 * column could not be read. The list is a column flex box that scrolls; a card has a floor height
 * (`min-height`), and a flex item with a floor may be shrunk down to it, so once the rows needed
 * more room than the list had, every card went back to its floor.
 *
 * The class, in web/src (title-row-scan.ts reads the JSX and the stylesheets):
 *  - squeezed: a row that holds a `.wn-title` has a `min-height` in px and sits in a column flex
 *    box that can run out of room. The row says `flex-shrink: 0`, or its box says it for all its
 *    rows (`:where(.box) > * { flex-shrink: 0 }`).
 *  - fixed: a row that holds a `.wn-title` has a `height` in px. It is `min-height`.
 *
 * The live half is tests/e2e/browser/text-fit-scan.spec.ts: it measures the main screens and
 * fails when a title is drawn outside its row.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'
import { SheetFacts, subjectOf, titleRowFindings, type RowFinding } from './title-row-scan'

const named = (found: RowFinding[]) => found.map((f) => `${f.kind} ${f.row}${f.box ? ` in ${f.box}` : ''}`)
const scan = (css: string, tsx: string) => named(titleRowFindings([['a.tsx', tsx]], new SheetFacts([['a.css', css]])))

/**
 * Rows that stay as they are, each with why. Keep it short: a list's row is never one of them,
 * it grows.
 */
const KEPT: Record<string, string> = {
  'fixed todo-group-project-header':
    "on a phone the stacked headings of Home are exactly 44 px, so each sticks right under the one above it (phone-fixes.css, N14); a project's name on two lines fits in that",
}

const LIST = '.list { display: flex; flex-direction: column; overflow-y: auto; } .row { display: flex; min-height: 28px; }'
const ROWS = 'const A = () => <div className="list">{items.map((t) => <div className="row" key={t.id}><span className="row-name wn-title">{t.title}</span></div>)}</div>'

describe('a row grows with its title', () => {
  it('finds a row with a floor in a column flex box that can run out of room', () => {
    expect(scan(LIST, ROWS)).toEqual(['squeezed row in list'])
    // A max-height, a height, or `min-height: 0` leave the box short of room as a scroller does.
    expect(scan(LIST.replace('overflow-y: auto', 'max-height: 260px'), ROWS)).toEqual(['squeezed row in list'])
    expect(scan(LIST.replace('overflow-y: auto', 'flex: 1; min-height: 0'), ROWS)).toEqual(['squeezed row in list'])
    // The title one element deeper, and the row's class with a state beside it.
    expect(scan(LIST, 'const A = () => <ul className="list"><li className={`row${on ? \' is-on\' : \'\'}`}><div className="row-main"><span className="wn-title">x</span></div></li></ul>')).toEqual(['squeezed row in list'])
  })

  it('passes a row that keeps its height, and a box that never squeezes', () => {
    expect(scan(`${LIST} .row { flex-shrink: 0; }`, ROWS)).toEqual([])
    expect(scan(`${LIST} .row { flex: none; }`, ROWS)).toEqual([])
    expect(scan(`${LIST} .row { flex: 0 0 auto; }`, ROWS)).toEqual([])
    expect(scan(`${LIST} :where(.list) > * { flex-shrink: 0; }`, ROWS)).toEqual([])
    // The box's word loses to a flex the row sets itself.
    expect(scan(`${LIST} :where(.list) > * { flex-shrink: 0; } .row { flex: 1 1 auto; }`, ROWS)).toEqual(['squeezed row in list'])
    // A box that grows with its rows, and one that stacks them as blocks.
    expect(scan(LIST.replace(' overflow-y: auto;', ''), ROWS)).toEqual([])
    expect(scan(LIST.replace(' flex-direction: column;', ''), ROWS)).toEqual([])
    // A row with no floor keeps its content's height by itself.
    expect(scan(LIST.replace('min-height: 28px', 'padding: 4px'), ROWS)).toEqual([])
    // A row that scrolls its own content is meant to shrink.
    expect(scan(`${LIST} .row { overflow-y: auto; }`, ROWS)).toEqual([])
    // A row with no title in it.
    expect(scan(LIST, ROWS.replace(' wn-title', ''))).toEqual([])
  })

  it('finds a fixed height on a row that holds a title', () => {
    expect(scan('.head { display: flex; height: 34px; }', 'const A = () => <div className="head"><span className="wn-title">x</span><button className="btn">y</button></div>')).toEqual(['fixed head'])
    expect(scan('.head { display: flex; min-height: 34px; }', 'const A = () => <div className="head"><span className="wn-title">x</span></div>')).toEqual([])
  })

  it('follows a row through a component, a render helper and a component that draws its own box', () => {
    const row = 'function Row({ t }) { return <div className="row"><span className="wn-title">{t.title}</span></div> }'
    // The row is what a component returns: its box is where the component is used. A component
    // that is not ours and takes no className draws no box.
    expect(scan(LIST, `${row}\nconst A = () => <div className="list"><SortableContext items={ids}>{items.map((t) => <Row key={t.id} t={t} />)}</SortableContext></div>`)).toEqual(['squeezed row in list'])
    // One of ours that puts its children in an element of its own: that element is the box.
    expect(scan(LIST, `${row}\nfunction Section({ children }) { return <section className="sec"><h3>Rows</h3>{children}</section> }\nconst A = () => <div className="list"><Section><Row t={t} /></Section></div>`)).toEqual([])
    // A render helper: its box is where it is called.
    expect(scan(LIST, 'function A() {\n  const row = (t) => (<button className="row"><span className="wn-title">{t.title}</span></button>)\n  return <div className="list">{items.map((t) => row(t))}</div>\n}')).toEqual(['squeezed row in list'])
    // A title inside one of our components is in the element that component draws, and from that
    // component's root the walk goes on from this use of it, never from another.
    const fold = 'function Fold({ children }) { return <button className="fold">{children}</button> }'
    const css = `${LIST} .fold { display: inline-flex; min-height: 24px; }`
    expect(scan(css, `${fold}\nconst A = () => <div className="list"><Fold><span className="wn-title">x</span></Fold></div>\nconst B = () => <div className="plain"><Fold>y</Fold></div>`)).toEqual(['squeezed fold in list'])
    expect(scan(css, `${fold}\nconst A = () => <div className="plain"><Fold><span className="wn-title">x</span></Fold></div>\nconst B = () => <div className="list"><Fold>y</Fold></div>`)).toEqual([])
    // A helper handed to the list by its name, and a component that shows its children on a condition.
    expect(scan(LIST, 'function A() {\n  const renderRow = (t) => <div className="row"><span className="wn-title">{t.title}</span></div>\n  return <div className="list">{items.map(renderRow)}</div>\n}')).toEqual(['squeezed row in list'])
    expect(scan(LIST, `${row}\nfunction Fold2({ open, children }) { return <section className="sec">{open && children}</section> }\nconst A = () => <div className="list"><Fold2 open><Row t={t} /></Fold2></div>`)).toEqual([])
    // A row built somewhere else (pushed to a list) has no known box.
    expect(scan(LIST, 'function A() {\n  const rows = []\n  for (const t of items) rows.push(<div className="row"><span className="wn-title">{t.title}</span></div>)\n  return <div className="list">{rows}</div>\n}')).toEqual([])
  })

  it('reads the classes an element always carries, and a rule only of an element with all its classes', () => {
    // A class list kept in a variable.
    expect(scan(LIST, 'function A() {\n  const className = [\'row\', on ? \'is-on\' : \'\'].filter(Boolean).join(\' \')\n  return <div className="list"><div className={className}><span className="wn-title">x</span></div></div>\n}')).toEqual(['squeezed row in list'])
    // A floor that needs a class the row only sometimes carries says nothing of the row.
    expect(scan('.list { display: flex; flex-direction: column; overflow-y: auto; } .row.is-tall { min-height: 60px; }', 'const A = () => <div className="list"><div className={`row${tall ? \' is-tall\' : \'\'}`}><span className="wn-title">x</span></div></div>')).toEqual([])
    // A column rule for another kind of the box says nothing of this one.
    expect(scan('.menu { overflow-y: auto; } .menu.is-card { display: flex; flex-direction: column; } .row { min-height: 28px; }', 'const A = () => <div className="menu"><div className="row"><span className="wn-title">x</span></div></div>')).toEqual([])
    // A rule of the row\'s pseudo-element is not a rule of the row.
    expect(scan(`${LIST.replace('min-height: 28px', 'padding: 0')} .row::after { min-height: 28px; }`, ROWS)).toEqual([])
    expect(subjectOf('.panel .row.is-on:hover')).toEqual({ all: ['row', 'is-on'], any: [] })
    expect(subjectOf('.panel :is(.card, .tile.big):not(.off)')).toEqual({ all: [], any: [[['card'], ['tile', 'big']]] })
    expect(subjectOf('.row::after')).toBeUndefined()
    expect(subjectOf('.panel > *')).toBeUndefined()
  })

  it('no row of web/src is squeezed to its floor or held at a fixed height', { timeout: 120_000 }, () => {
    const read = (exts: string[]) => walk(WEB_SRC, exts).filter((f) => !/\.test\.|\.spec\./.test(f)).map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')])
    const found = titleRowFindings(read(['.tsx']), new SheetFacts(read(['.css'])))
    const lines = found.filter((f) => !(named([f])[0]! in KEPT)).map((f) => `${named([f])[0]} (${f.file}:${f.line})`)
    expect(lines, 'A row that holds a wrapping title (.wn-title) cannot grow with it. squeezed: it has a min-height and sits in a column flex box that can run out of room, which shrinks it to that floor: say `flex-shrink: 0` on the row, or `:where(.box) > * { flex-shrink: 0 }` on the box. fixed: say `min-height`, not `height`').toEqual([])
    // A kept row that is gone (or fixed) leaves the list.
    expect(Object.keys(KEPT).filter((k) => !named(found).includes(k)), 'These kept rows are no longer found: delete their lines').toEqual([])
  })
})
