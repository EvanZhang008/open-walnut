/**
 * The numbers Home's row carries (columnSizing.ts homeRowFloorVars) are registered as not inherited,
 * and MainPage sets them on each box whose rule reads them.
 *
 * Inherited, every box under the row carried them, so a new column (Cmd+N) changing
 * --home-columns restyled every box of every chat on Home: 57,556 elements and about 600 ms of one
 * Cmd+N's style pass on a heavy Home, where the same change not inherited took 47 ms
 * (2026-12-10, a trace and a style experiment on the heavy Home fixture). Passed down from the row
 * with `--x: inherit` instead, WebKit kept the columns' old --home-columns after a Cmd+N (four
 * columns' floors for five), so each reading box gets them itself. A new number added to
 * homeRowFloorVars fails here until it is registered; a rule reading one on any other box fails,
 * and so does a reading box MainPage stops giving them to, or a script reading one.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { homeRowFloorVars } from '../../web/src/pages/columnSizing'

const WEB_SRC = path.resolve(import.meta.dirname, '../../web/src')
const files = (fs.readdirSync(WEB_SRC, { recursive: true }) as string[]).map((f) => path.join(WEB_SRC, f))
const css = files.filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(f, 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
const mainPage = fs.readFileSync(path.join(WEB_SRC, 'pages/MainPage.tsx'), 'utf8')
const names = Object.keys(homeRowFloorVars({ columns: 3, chatShown: true, sideBars: 1, todoWidth: '300px', phone: false })!)

/** The boxes MainPage gives the numbers to, by the class their rules name. */
const READERS = ['main-page-right', 'main-page-chat', 'main-page-sessions-area', 'main-page-session-column']

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** `var(--name` exactly (not a longer name that starts the same). */
const reads = (body: string, name: string) => new RegExp(`var\\(\\s*${esc(name)}(?![\\w-])`).test(body)

/** Every rule's selectors and declarations (an @media block's rules are read too). */
function rules(): Array<{ selectors: string[]; body: string }> {
  const out: Array<{ selectors: string[]; body: string }> = []
  for (const m of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const sel = m[1]!.trim()
    if (sel.startsWith('@')) continue
    out.push({ selectors: sel.split(',').map((s) => s.trim()), body: m[2]! })
  }
  return out
}

/** Each JSX opening tag in MainPage whose className names `cls`, from `<` to its closing `>`. */
function tagsWithClass(cls: string): string[] {
  const out: string[] = []
  for (let at = mainPage.indexOf('<div'); at >= 0; at = mainPage.indexOf('<div', at + 1)) {
    let depth = 0
    let end = at
    for (; end < mainPage.length; end++) {
      const c = mainPage[end]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) break
    }
    const tag = mainPage.slice(at, end + 1)
    if (new RegExp(`className=\\{?[\`"]${esc(cls)}(?![\\w-])`).test(tag)) out.push(tag)
  }
  return out
}

describe("Home row's numbers", () => {
  it('are each registered as not inherited', () => {
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      const reg = new RegExp(`@property\\s+${esc(name)}\\s*\\{[^}]*inherits:\\s*false`)
      expect(reg.test(css), `${name} is set inline on Home's row: register it with @property { inherits: false } (globals.css, "Floors")`).toBe(true)
    }
  })

  it('are read only on the boxes MainPage sets them on, never passed down', () => {
    for (const r of rules()) {
      for (const name of names) {
        expect(new RegExp(`${esc(name)}\\s*:\\s*inherit\\b`).test(r.body), `${r.selectors.join(', ')} passes ${name} down: WebKit keeps the old value; set it on the box`).toBe(false)
        if (!reads(r.body, name)) continue
        for (const sel of r.selectors) {
          const box = sel.split(/\s*>\s*|\s+/).pop()!.replace(/:not\([^)]*\)/g, '').replace(/^\./, '')
          expect(READERS, `${sel} reads ${name}: set it on that box in MainPage (homeRowFloor) and list it here`).toContain(box)
        }
      }
    }
  })

  it('are set by MainPage on every box of those classes', () => {
    // colStyle carries them in both of its forms.
    expect(mainPage).toMatch(/const colStyle: React\.CSSProperties = colCount >= 2\s*\?\s*\{ \.\.\.homeRowFloor,[^\n]*\n\s*:\s*\{ \.\.\.homeRowFloor \};/)
    for (const cls of READERS) {
      const tags = tagsWithClass(cls)
      expect(tags.length, `MainPage draws a .${cls}`).toBeGreaterThan(0)
      for (const tag of tags) {
        // A phone-parked column (one pane at a time) has no floors: homeRowFloorVars gives none there.
        if (tag.includes('data-phone-parked')) continue
        expect(/homeRowFloor|colStyle/.test(tag), `this .${cls} gets no floor numbers:\n${tag.slice(0, 300)}`).toBe(true)
      }
    }
  })

  it('are read by no script', () => {
    for (const f of files.filter((x) => /\.(ts|tsx)$/.test(x) && !x.endsWith(`${path.sep}columnSizing.ts`))) {
      const src = fs.readFileSync(f, 'utf8')
      for (const name of names) expect(src.includes(name), `${path.relative(WEB_SRC, f)} names ${name}`).toBe(false)
    }
  })
})
