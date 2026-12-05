/**
 * The white words on a solid key read 4.5:1 or more, on every accent a surface gives the key, in
 * both themes (standard.md, `.btn-primary`).
 *
 * 2026-12-05: in the dark theme a chat turns the accent into its grey (#8E8E93,
 * chat-palette.css), and the primary key's fill, that accent 86% toward black, came out
 * rgb(122, 122, 126): white read 4.27:1 on it (a thread card's Acknowledge key in a session
 * panel). The rule was written in a comment and held for the two blues it was tried on.
 *
 * The class: a solid key's fill is made from a colour a surface may swap, and nothing measured
 * the result. This file reads the tokens from the stylesheets and measures every one:
 *  - each value `--accent` is given anywhere (the themes' blue, a chat's grey, the hue a card
 *    that waits on the person takes back), in the light and the dark theme, at rest and under
 *    the pointer; a value it cannot resolve to a colour fails, so a new palette is measured;
 *  - the solid red confirm the same way;
 *  - no stylesheet mixes its own share of the accent into the key's shade: a copy of the fill
 *    uses the family's two share tokens, so it changes with them;
 *  - and the rules that write white on the accent as it comes (a day number, a selected tab, a
 *    key drawn outside the family) are counted, so no new one joins them: white reads 4.0:1 on
 *    the light blue, 3.7:1 on the dark one and 3.3:1 on a dark chat's grey.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB = path.resolve(__dirname, '../../web/src')
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? walk(p) : /\.css$/.test(e.name) ? [p] : []
})

type Decl = { file: string; scope: string; dark: boolean; name: string; value: string }

/** The start of a selector that says which theme the page wears. */
const THEME_HEAD = /^:root(?:\[data-theme=['"](?:dark|light)['"]\]|:not\(\[data-theme\]\))\s*/

/** Every custom property declared in a stylesheet, with whether its rule is the dark theme's
 *  (`[data-theme="dark"]`, or inside `prefers-color-scheme: dark`) and its scope: the selector
 *  without the theme (`:root` for the page, `.ext-panel` for a surface with a palette of its own). */
function declarations(file: string, src: string): Decl[] {
  const css = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Decl[] = []
  const stack: string[] = []
  let text = ''
  const flush = () => {
    const selector = (stack[stack.length - 1] ?? '').replace(/\s+/g, ' ')
    const dark = /data-theme=['"]dark['"]/.test(selector) || stack.some((h) => /prefers-color-scheme:\s*dark/.test(h))
    const scope = selector.replace(THEME_HEAD, '') || ':root'
    for (const m of text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)) out.push({ file, scope, dark, name: m[1]!, value: m[2]!.trim() })
    text = ''
  }
  for (const c of css) {
    if (c === '{') { stack.push(text.trim()); text = '' }
    else if (c === '}') { flush(); stack.pop() }
    else text += c
  }
  return out
}

const all = walk(WEB).flatMap((f) => declarations(path.relative(WEB, f), fs.readFileSync(f, 'utf8')))
type Theme = 'light' | 'dark'
const THEMES: Theme[] = ['light', 'dark']

/** A token's value in a scope in a theme: the dark theme's own there, else the one every theme has. */
function valueIn(scope: string, name: string, theme: Theme): string {
  const here = all.filter((d) => d.name === name && d.scope === scope)
  const dark = [...new Set(here.filter((d) => d.dark).map((d) => d.value.toLowerCase()))]
  expect(dark.length, `${name} in ${scope}: the dark theme's two blocks (the picked theme, the system's) say the same`).toBeLessThanOrEqual(1)
  if (theme === 'dark' && dark.length) return dark[0]!
  const light = [...new Set(here.filter((d) => !d.dark).map((d) => d.value.toLowerCase()))]
  expect(light, `${name} is declared once in ${scope}`).toHaveLength(1)
  return light[0]!
}
const rootValue = (name: string, theme: Theme): string => valueIn(':root', name, theme)

type Rgb = [number, number, number]
const hex = (v: string): Rgb | null => {
  const m = v.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return null
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb
}
/** A value as a colour in a theme: a hex, or a var() of a root token that is one. */
function colour(value: string, theme: Theme, seen: string[] = []): Rgb {
  const direct = hex(value)
  if (direct) return direct
  const ref = value.match(/^var\((--[\w-]+)\)$/)
  expect(ref, `"${value}"${seen.length ? ` (through ${seen.join(' > ')})` : ''} is a colour this guard can read: a hex or a var() of a root token; teach it the new form`).not.toBeNull()
  expect(seen).not.toContain(ref![1])
  return colour(rootValue(ref![1]!, theme), theme, [...seen, ref![1]!])
}
const percent = (v: string): number => {
  const m = v.match(/^(\d+(?:\.\d+)?)%$/)
  expect(m, `"${v}" is a percentage`).not.toBeNull()
  return Number(m![1])
}
/** color-mix(in srgb, a share%, b). */
const mix = (a: Rgb, share: number, b: Rgb): Rgb => a.map((x, i) => (x * share + b[i]! * (100 - share)) / 100) as Rgb
const lum = (c: Rgb): number => {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const ratio = (a: Rgb, b: Rgb): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

const buttons = fs.readFileSync(path.join(WEB, 'styles/buttons.css'), 'utf8')

describe('the white words on a solid key read 4.5:1 or more', () => {
  it('the measure finds the 2026-12-05 key and passes the blues the rule was written for', () => {
    const white: Rgb = [255, 255, 255]
    expect(ratio(white, mix(hex('#8e8e93')!, 86, [0, 0, 0]))).toBeLessThan(4.5)
    expect(ratio(white, mix(hex('#8e8e93')!, 86, [0, 0, 0]))).toBeGreaterThan(4.2)
    expect(ratio(white, mix(hex('#007AFF')!, 86, [0, 0, 0]))).toBeGreaterThan(4.5)
    expect(ratio(white, [255, 255, 255])).toBe(1)
    expect(Math.round(ratio(white, [0, 0, 0]))).toBe(21)
  })

  it('the family makes the fill from the accent, the two share tokens and the shade, and writes white on it', () => {
    expect(buttons).toMatch(/--btn-primary-fill: color-mix\(in srgb, var\(--accent\) var\(--btn-primary-share\), var\(--btn-shade\)\);/)
    expect(buttons).toMatch(/--btn-primary-fill-hover: color-mix\(in srgb, var\(--accent\) var\(--btn-primary-share-hover\), var\(--btn-shade\)\);/)
    expect(buttons).toMatch(/\.btn-primary\s*\{\s*background:\s*var\(--btn-primary-fill\);\s*color:\s*var\(--on-accent\);/)
    expect(buttons).toMatch(/\.btn-primary\.btn-danger\s*\{\s*background:\s*var\(--btn-danger-fill\);\s*color:\s*var\(--on-accent\);/)
    for (const theme of THEMES) expect(colour(rootValue('--on-accent', theme), theme), theme).toEqual([255, 255, 255])
  })

  it('on every accent a surface gives the key, in both themes, at rest and under the pointer', () => {
    // Every place that gives --accent a value: the page, a chat (its grey), the cards that take
    // the hue back, a surface with a palette of its own.
    const scopes = [...new Set(all.filter((d) => d.name === '--accent').map((d) => d.scope))]
    expect(scopes, 'the page is one of them').toContain(':root')
    expect(scopes.length, 'the page, a chat, the hue taken back').toBeGreaterThanOrEqual(4)
    const measured: string[] = []
    for (const theme of THEMES) {
      const white = colour(rootValue('--on-accent', theme), theme)
      const shade = colour(rootValue('--btn-shade', theme), theme)
      for (const scope of scopes) {
        const value = valueIn(scope, '--accent', theme)
        const accent = colour(value, theme)
        for (const token of ['--btn-primary-share', '--btn-primary-share-hover']) {
          const share = percent(rootValue(token, theme))
          const r = ratio(white, mix(accent, share, shade))
          measured.push(`${theme} ${value} ${token}`)
          expect(r, `${theme}, ${scope.slice(0, 60)}: white on the accent ${value} (rgb ${accent}) kept ${share}% (${token}) reads ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
    // A chat is one of them, and both themes were read for every one.
    expect(scopes.some((s) => /(^|,\s*)\.session-panel(,|$)/.test(s)), 'the rule that gives a chat its accent').toBe(true)
    expect(measured.length).toBe(scopes.length * 4)
    // No surface but the page sets the shares or the shade: the ones read above are the ones a key gets.
    for (const token of ['--btn-primary-share', '--btn-primary-share-hover', '--btn-shade', '--on-accent']) {
      expect([...new Set(all.filter((d) => d.name === token).map((d) => d.scope))], token).toEqual([':root'])
    }
  })

  it('the pointer\'s fill is darker than the resting one, in both themes', () => {
    for (const theme of THEMES) {
      expect(percent(rootValue('--btn-primary-share-hover', theme)), theme).toBeLessThanOrEqual(percent(rootValue('--btn-primary-share', theme)) - 8)
    }
  })

  it('the solid red confirm reads 4.5:1 or more too', () => {
    for (const theme of THEMES) {
      const white = colour(rootValue('--on-accent', theme), theme)
      const shade = colour(rootValue('--btn-shade', theme), theme)
      const red = colour(rootValue('--error', theme), theme)
      for (const token of ['--btn-danger-fill', '--btn-danger-fill-hover']) {
        const m = buttons.match(new RegExp(`${token}: color-mix\\(in srgb, var\\(--error\\) (\\d+)%, var\\(--btn-shade\\)\\);`))
        expect(m, token).not.toBeNull()
        const r = ratio(white, mix(red, Number(m![1]), shade))
        expect(r, `${theme}: white on ${token} reads ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('no stylesheet mixes a share of its own into a solid accent fill', () => {
    const own = walk(WEB).flatMap((f) => {
      const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      return [...css.matchAll(/color-mix\(in srgb, var\(--accent\) \d+(?:\.\d+)?%, (?:var\(--btn-shade\)|#000(?:000)?|black)\)/g)].map((m) => `${path.relative(WEB, f)}: ${m[0]}`)
    })
    expect(own, 'a fill under white words takes the family\'s shares: color-mix(in srgb, var(--accent) var(--btn-primary-share), var(--btn-shade)), and -hover').toEqual([])
  })

  it('no new rule writes white on the accent as it comes', () => {
    // A rule with `color: var(--on-accent)` on `background: var(--accent)`. Lower this when one
    // goes; a new key is a family key (.btn.btn-primary), a new fill takes the family's shares.
    const KNOWN = 40
    const raw = walk(WEB).flatMap((f) => {
      const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => /(?:^|[;\s])color:\s*var\(--on-accent\)/.test(m[2]!) && /background(?:-color)?:\s*var\(--accent\)\s*(?:;|$)/.test(m[2]!.trim()))
        .map((m) => `${path.relative(WEB, f)}: ${m[1]!.trim().replace(/\s+/g, ' ').slice(0, 80)}`)
    })
    expect(raw.length, `${KNOWN} are known (more: a new one joined; fewer: lower KNOWN to keep it gone):\n${raw.join('\n')}`).toBe(KNOWN)
  })
})
