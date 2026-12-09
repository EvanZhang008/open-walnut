/**
 * Icons that sit side by side draw one line.
 *
 * The UI audit of 2026-12-09 measured every icon on the user's pages (WebKit, 1512 px): of the
 * rail's 13 icons at 16 px, 7 drew a 1.33 px line and 6 a 1.13 px one, on every page. Four app
 * icons, the quick bar's rail key and the side panel icon declared a 1.7 line on their 24 box
 * where the rest of the set declares 2, one of them had no round caps, the shipped plugins'
 * icons declared 1.8 and a plugin the user installed 1.7.
 *
 *  - `web/src/apps/icons.tsx` is one set: a 24 box, a line of 2, round caps and joins.
 *  - Every file that draws a rail link (`sidebar-link`) draws its 24 box icons with that line,
 *    and so does the side panel icon, which shows the same shape beside the rail's toggle.
 *  - A shipped plugin's app icon draws the same line, in its `icon.svg` and in the icon of its
 *    `web.tsx` (docs/reference/plugin-development.md shows it).
 *  - On the rail a line icon reads the set's line whatever it declares: the rail's stylesheet
 *    sets it, on the svg or on its shapes, whichever says `fill="none"`. An app whose icon is a
 *    picture (an `<img>`: a webview app's own `app/icon.svg`) is not a line icon and is not read.
 *
 * A new icon that declares another line, or a line this guard cannot read, fails here, named.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { openingTags } from './jsx-scan'
import { scanCss, walk } from './css-scan'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB_SRC = path.join(ROOT, 'web/src')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const LINE = '2'

/** One attribute of an opening tag, `name="value"` or `name={value}`; undefined when it is not written. */
export function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|\\{([^}]*)\\})`).exec(tag)
  return m ? (m[1] ?? m[2]).trim() : undefined
}

/** What is wrong with a set icon's opening tag, or nothing. */
export function setIconFaults(tag: string, line: string): string[] {
  const out: string[] = []
  if (attr(tag, 'viewBox') !== '0 0 24 24') out.push(`box ${attr(tag, 'viewBox') ?? 'none'}, not 0 0 24 24`)
  if (attr(tag, 'strokeWidth') !== line) out.push(`line ${attr(tag, 'strokeWidth') ?? 'none'}, not ${line}`)
  if (attr(tag, 'strokeLinecap') !== 'round') out.push('no round caps')
  if (attr(tag, 'strokeLinejoin') !== 'round') out.push('no round joins')
  return out
}

/** Every line a piece of source declares, on an svg or on its shapes: a number as written, or the
 *  expression when it is not a number (`{LINE}`), which no reader here can follow. */
export function linesOf(src: string): string[] {
  return [...src.matchAll(/(?:strokeWidth|stroke-width)=(?:"([^"]*)"|\{([^}]*)\})/g)].map((m) => (m[1] ?? m[2]).trim())
}

/** Each svg of a source: its opening tag and everything up to its end. */
export function svgs(src: string): { tag: string; whole: string }[] {
  const out: { tag: string; whole: string }[] = []
  let from = 0
  for (const tag of openingTags(src, 'svg')) {
    const at = src.indexOf(tag, from)
    const end = src.indexOf('</svg>', at)
    out.push({ tag, whole: src.slice(at, end < 0 ? at + tag.length : end) })
    from = at + tag.length
  }
  return out
}

/** The lines of a source's 24 box icons that are not the set's line. */
export function offLines(src: string): string[] {
  return svgs(src).filter((s) => attr(s.tag, 'viewBox') === '0 0 24 24').flatMap((s) => linesOf(s.whole)).filter((w) => w !== LINE)
}

const plugins = (): string[] => ['plugin-store', 'examples/plugins'].flatMap((dir) =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `${dir}/${d.name}`))

/** The app icon a plugin's web entry declares, `function XIcon(` or `const XIcon =`, up to its svg's end. */
export function pluginIconBody(src: string): string | undefined {
  const at = src.search(/(?:function|const) \w+Icon\b\s*[(=]/)
  if (at < 0) return undefined
  const end = src.indexOf('</svg>', at)
  return end < 0 ? undefined : src.slice(at, end)
}

describe('icons that sit side by side draw one line', () => {
  it('the app icon set is one box and one line', () => {
    const src = read('web/src/apps/icons.tsx')
    const tags = openingTags(src, 'svg')
    expect(tags.length, 'the scan reads the set').toBeGreaterThan(12)
    const faults = tags.map((t, i) => ({ i, f: setIconFaults(t, LINE) })).filter((x) => x.f.length).map((x) => `icon ${x.i + 1}: ${x.f.join(', ')}`)
    expect(faults, 'web/src/apps/icons.tsx: an icon off the set').toEqual([])
    expect(offLines(src), 'a shape of the set with a line of its own').toEqual([])
  })

  it("every file that draws a rail link draws the set's line, and so does the side panel icon", () => {
    const files = walk(WEB_SRC, ['.tsx']).filter((f) => /\bsidebar-link\b/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f)).sort()
    expect(files, 'the files that draw a rail link').toContain('web/src/components/layout/Sidebar.tsx')
    expect(files).toContain('web/src/components/quickbar/QuickBarRailButton.tsx')
    const faults = files.flatMap((rel) => offLines(read(rel)).map((w) => `${rel}: line ${w}`))
    const side = openingTags(read('web/src/components/common/Icons.tsx').split('export const ICON_SIDE_PANEL')[1] ?? '', 'svg')[0] ?? ''
    expect(side, 'ICON_SIDE_PANEL is read').not.toBe('')
    faults.push(...setIconFaults(side, LINE).map((f) => `ICON_SIDE_PANEL: ${f}`))
    expect(faults).toEqual([])
  })

  it('the rail gives every line icon the same line, whatever it declares', () => {
    const rel = 'web/src/styles/globals.css'
    const lines = scanCss(rel, read(rel)).filter((d) => d.prop === 'stroke-width' && d.selectors.some((x) => x.startsWith('.sidebar-link svg')))
    expect(lines.map((d) => d.value)).toEqual([LINE])
    // The svg or its shapes may hold the line, and either may hold `fill="none"`; a filled shape keeps its outline.
    expect(lines[0].selectors.map((x) => x.replace(/\s+/g, ' ')).sort()).toEqual([
      ".sidebar-link svg[viewBox='0 0 24 24'] [stroke-width][fill='none']",
      ".sidebar-link svg[viewBox='0 0 24 24'][fill='none'] [stroke-width]:not([fill])",
      ".sidebar-link svg[viewBox='0 0 24 24'][stroke-width]:not([fill])",
      ".sidebar-link svg[viewBox='0 0 24 24'][stroke-width][fill='none']",
    ])
  })

  it("a shipped plugin's app icon draws the set's line", () => {
    const faults: string[] = []
    let icons = 0, entries = 0
    for (const dir of plugins()) {
      const svg = path.join(ROOT, dir, 'icon.svg')
      if (fs.existsSync(svg)) {
        icons++
        const text = fs.readFileSync(svg, 'utf8')
        const off = linesOf(text).filter((w) => w !== LINE)
        if (!text.includes('viewBox="0 0 24 24"')) faults.push(`${dir}/icon.svg: not a 24 box`)
        if (off.length) faults.push(`${dir}/icon.svg: line ${off.join(', ')}`)
      }
      const web = path.join(ROOT, dir, 'src/web.tsx')
      if (!fs.existsSync(web)) continue
      const src = fs.readFileSync(web, 'utf8')
      // A web entry that names an icon (`icon: XIcon`) must show it to this guard.
      if (!/\bicon:\s*\w+/.test(src)) continue
      entries++
      const body = pluginIconBody(src)
      if (!body) { faults.push(`${dir}/src/web.tsx: its app icon is not a function or const named ...Icon this guard can read`); continue }
      const off = linesOf(body).filter((w) => w !== LINE)
      if (off.length) faults.push(`${dir}/src/web.tsx: line ${off.join(', ')}`)
    }
    expect(icons, 'the scan reads the icon.svg files of the plugins').toBeGreaterThan(4)
    expect(entries, 'the scan reads the web entries of the plugins').toBeGreaterThan(3)
    expect(faults).toEqual([])
  })

  it('the readers see an icon off the set', () => {
    const good = '<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">'
    expect(setIconFaults(good, LINE)).toEqual([])
    expect(setIconFaults(good.replace('strokeWidth="2"', 'strokeWidth="1.7"'), LINE)).toEqual(['line 1.7, not 2'])
    expect(setIconFaults(good.replace(' strokeLinecap="round"', ''), LINE)).toEqual(['no round caps'])
    expect(setIconFaults(good.replace('0 0 24 24', '0 0 16 16'), LINE)).toEqual(['box 0 0 16 16, not 0 0 24 24'])
    expect(linesOf('<circle strokeWidth="1.8" /><path stroke-width="1.7" /><line strokeWidth={2} /><rect strokeWidth={LINE} />')).toEqual(['1.8', '1.7', '2', 'LINE'])
    // A line on a shape, a line this guard cannot follow, and an icon on another box (left alone).
    expect(offLines(`${good}<path strokeWidth="1.7" d="M1 1" /></svg>`)).toEqual(['1.7'])
    expect(offLines(`${good}<path strokeWidth={THIN} d="M1 1" /></svg>`)).toEqual(['THIN'])
    expect(offLines('<svg viewBox="0 0 22 22"><circle strokeWidth="2.4" /></svg>')).toEqual([])
    expect(offLines(`${good}<path d="M1 1" /></svg><svg viewBox="0 0 24 24" strokeWidth="1.5"><path /></svg>`)).toEqual(['1.5'])
    expect(pluginIconBody('function DemoIcon({ size }) { return <svg><path strokeWidth="1.8" /></svg> }')).toContain('strokeWidth="1.8"')
    expect(pluginIconBody('const DemoIcon = ({ size }) => <svg strokeWidth="1.8"><path /></svg>')).toContain('strokeWidth="1.8"')
    expect(pluginIconBody('const x = 1')).toBeUndefined()
  })
})
