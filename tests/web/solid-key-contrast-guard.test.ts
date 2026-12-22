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
 *  - the red label of a danger key on the plain key's grey fill, over each of the page's
 *    surfaces, at rest and under the pointer (2026-12-05, measured on a card in the dark theme:
 *    3.0:1; a fix of 12-02 was taken back and kept for one plugin's card only);
 *  - white words outside the family (a picked day or tab, today's number, a count, the person's
 *    bubble, a key a screen draws itself) stand on the same fill, `--accent-fill`: every surface
 *    that swaps the accent declares it again, so it follows; no rule writes white on the accent
 *    as it comes (4.0:1 on the light blue, 3.7:1 on the dark one, 3.3:1 on a dark chat's grey),
 *    and none mixes a fill of its own;
 *  - words on a state colour: white read 3.55:1 on the error red and 2.2:1 on the amber and the
 *    green. Red under white words is `--error-fill`; words on amber or green are `--on-warning`
 *    and `--on-success`, said again by every surface that swaps those colours.
 *
 * White on a fill is looked for in one rule and across a base rule and its state (`.hud` writes
 * white, `.hud.is-rec` gives the red), in plain CSS and in a `.css.ts`; the page colour written as
 * words (`--bg`, white in the light theme) counts as white on a state colour. Out of reach: a
 * colour an element inherits from another element, and an inline style.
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
/** A value as a colour in a theme: a hex, a var() of a root token that is one, or a mix of two such. */
function colour(value: string, theme: Theme, seen: string[] = []): Rgb {
  const direct = hex(value)
  if (direct) return direct
  const mixed = value.match(/^color-mix\(in srgb, (var\(--[\w-]+\)|#[0-9a-f]{3,6}) (\d+(?:\.\d+)?)%, (var\(--[\w-]+\)|#[0-9a-f]{3,6})\)$/i)
  if (mixed) return mix(colour(mixed[1]!, theme, seen), Number(mixed[2]), colour(mixed[3]!, theme, seen))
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

/** Every stylesheet: plain CSS and the ones written in a .css.ts (a Board's frame). */
const sheets = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? sheets(p) : /\.css(?:\.ts)?$/.test(e.name) ? [p] : []
})
/** A selector list cut at the commas that are not inside brackets. */
const splitTop = (list: string): string[] => {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const c of list) {
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    if (c === ',' && depth === 0) { out.push(cur); cur = '' } else cur += c
  }
  return [...out, cur]
}
/** The element a selector styles: the tag, the classes and the pseudo-element of its last compound. */
const subject = (selector: string): string[] => {
  const flat = selector.replace(/\[[^\]]*\]/g, '').replace(/:(?:not|is|where|has)\((?:[^()]|\([^()]*\))*\)/g, '').trim()
  const last = flat.split(/[\s>+~]+/).pop() ?? ''
  return [...last.matchAll(/^[a-z][\w-]*|\.[\w-]+|::[\w-]+/gi)].map((m) => m[0])
}
type Rule = { at: string; subjects: string[][]; body: string }
const rules: Rule[] = sheets(WEB).sort().flatMap((f) => {
  const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    at: `${path.relative(WEB, f)}: ${m[1]!.trim().replace(/\s+/g, ' ').slice(-90)}`,
    subjects: splitTop(m[1]!).map(subject).filter((s) => s.length > 0),
    body: m[2]!,
  }))
})
const hasColour = /(?:^|[;\s])color:/
/** The rules that put white words on a fill `isFill` names: the white and the fill in one rule, or
 *  the fill in a rule with no colour of its own for an element another rule writes white on (a
 *  base rule and its state: `.hud { color: white }` and `.hud.is-rec { background: red }`). */
const whiteOn = (white: RegExp, isFill: (body: string) => boolean): string[] => {
  const whites = rules.filter((r) => white.test(r.body))
  const sameElement = (w: Rule, f: Rule): boolean => w.subjects.some((ws) => f.subjects.some((fs2) => ws.every((c) => fs2.includes(c))))
  return rules
    .filter((r) => isFill(r.body))
    .filter((r) => white.test(r.body) || (!hasColour.test(r.body) && whites.some((w) => sameElement(w, r))))
    .map((r) => r.at)
}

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

  it('every surface that swaps the accent declares the fill under white words again, made the same way', () => {
    // A custom property that reads var(--accent) is worked out where it is declared: a chat that
    // sets --accent and not --accent-fill would keep the page's blue under its white words.
    const scopes = [...new Set(all.filter((d) => d.name === '--accent').map((d) => d.scope))]
    for (const scope of scopes) {
      for (const theme of THEMES) {
        expect(valueIn(scope, '--accent-fill', theme), `${scope}: --accent-fill`).toBe('color-mix(in srgb, var(--accent) var(--btn-primary-share), var(--btn-shade))')
        expect(valueIn(scope, '--accent-fill-hover', theme), `${scope}: --accent-fill-hover`).toBe('color-mix(in srgb, var(--accent) var(--btn-primary-share-hover), var(--btn-shade))')
      }
    }
    // And nowhere else: a fill declared on a surface that keeps the page's accent says nothing new.
    for (const token of ['--accent-fill', '--accent-fill-hover']) {
      expect([...new Set(all.filter((d) => d.name === token).map((d) => d.scope))].sort(), token).toEqual([...scopes].sort())
    }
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
    // The ink key of a thread card takes no accent: its own words and fill are read below.
    const ink = '.org-thread.is-keys-below .org-thread-ack-all'
    for (const token of ['--btn-primary-share', '--btn-primary-share-hover', '--btn-shade', '--on-accent']) {
      expect([...new Set(all.filter((d) => d.name === token && d.scope !== ink).map((d) => d.scope))], token).toEqual([':root'])
    }
    const inkRule = Object.fromEntries(all.filter((d) => d.scope === ink).map((d) => [d.name, d.value]))
    expect(inkRule).toMatchObject({ '--on-accent': 'var(--bg)', '--btn-primary-fill': 'var(--fg)', '--btn-primary-fill-hover': 'var(--fg-secondary)' })
    for (const theme of THEMES) for (const fill of ['--fg', '--fg-secondary']) {
      const r = ratio(colour(rootValue('--bg', theme), theme), colour(rootValue(fill, theme), theme))
      expect(r, `${theme}: the ink key's words on ${fill} read ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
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
      // The confirm's resting fill is the one red under white words (--error-fill).
      expect(buttons).toMatch(/--btn-danger-fill: var\(--error-fill\);/)
      for (const token of ['--error-fill', '--btn-danger-fill-hover']) {
        const m = buttons.match(new RegExp(`${token}: color-mix\\(in srgb, var\\(--error\\) (\\d+)%, var\\(--btn-shade\\)\\);`))
        expect(m, token).not.toBeNull()
        const r = ratio(white, mix(red, Number(m![1]), shade))
        expect(r, `${theme}: white on ${token} reads ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('a danger key\'s red label reads 4.5:1 or more on the plain key, over every surface, in both themes', () => {
    // The label: the error red, its share toward the text colour. The key under it: the text
    // colour at the key's strength over the surface; under the pointer, the red at 10% over it.
    expect(buttons).toMatch(/--btn-danger-text: color-mix\(in srgb, var\(--error\) var\(--btn-danger-share\), var\(--fg\)\);/)
    expect(buttons).toMatch(/--btn-fill: color-mix\(in srgb, var\(--fg\) var\(--btn-strength\), var\(--btn-under, transparent\)\);/)
    expect(buttons).toMatch(/\.btn-danger \{ color: var\(--btn-danger-text\); \}\n\.btn-danger:hover:not\(:disabled\):not\(\[aria-disabled='true'\]\) \{\n  background: color-mix\(in srgb, var\(--error\) 10%, transparent\);\n\}/)
    for (const theme of THEMES) {
      const fg = colour(rootValue('--fg', theme), theme)
      const red = colour(rootValue('--error', theme), theme)
      const label = mix(red, percent(rootValue('--btn-danger-share', theme)), fg)
      for (const surface of ['--bg', '--bg-secondary', '--bg-tertiary']) {
        const under = colour(rootValue(surface, theme), theme)
        const rest = ratio(label, mix(fg, percent(rootValue('--btn-strength', theme)), under))
        const pointer = ratio(label, mix(red, 10, under))
        expect(rest, `${theme}, on ${surface}: the label rgb ${label.map(Math.round)} on the key at rest reads ${rest.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
        expect(pointer, `${theme}, on ${surface}: under the pointer ${pointer.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
      }
      // Still a red: more red than green or blue by a clear step, so it does not read as the plain label.
      expect(label[0]! - Math.max(label[1]!, label[2]!), `${theme}: the label keeps its red`).toBeGreaterThanOrEqual(60)
    }
    // One label everywhere: only the page sets the key's strength and the label's share, and the
    // surface that is dark in every theme (.wn-on-dark), which takes the dark theme's two together.
    for (const token of ['--btn-danger-share', '--btn-strength']) {
      expect([...new Set(all.filter((d) => d.name === token).map((d) => d.scope))].sort(), token).toEqual(['.wn-on-dark', ':root'])
      for (const theme of THEMES) expect(valueIn('.wn-on-dark', token, theme), `.wn-on-dark ${token}`).toBe(rootValue(token, 'dark'))
    }
    expect(all.filter((d) => d.name === '--btn-danger-text').map((d) => `${d.file}: ${d.scope}`)).toEqual(['styles/buttons.css: .btn'])
  })

  it('no stylesheet mixes a share of its own into a solid accent fill', () => {
    const own = walk(WEB).flatMap((f) => {
      const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      return [...css.matchAll(/color-mix\(in srgb, var\(--accent\) \d+(?:\.\d+)?%, (?:var\(--btn-shade\)|#000(?:000)?|black)\)/g)].map((m) => `${path.relative(WEB, f)}: ${m[0]}`)
    })
    expect(own, 'a fill under white words is var(--accent-fill), and var(--accent-fill-hover) under the pointer').toEqual([])
    // The mix itself is written only where a token is declared (the surface's --accent-fill, the key's own fill).
    const byHand = walk(WEB).flatMap((f) => {
      const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      return [...css.matchAll(/([\w-]+)\s*:\s*color-mix\(in srgb, var\(--accent\) var\(--btn-primary-share(?:-hover)?\), var\(--btn-shade\)\)/g)]
        .filter((m) => !/^--(?:accent-fill|btn-primary-fill)(?:-hover)?$/.test(m[1]!))
        .map((m) => `${path.relative(WEB, f)}: ${m[0]}`)
    })
    expect(byHand, 'write var(--accent-fill) or var(--accent-fill-hover)').toEqual([])
  })

  it('no rule writes white on an accent as it comes', () => {
    // White words (--on-accent, a white written out, a Board's --wn-accent-fg) on a fill that
    // names an accent: the theme's, its lighter one for the pointer, or another name for one (the
    // Ask Walnut amber, the hue a chat keeps, a Board's own). The fill is var(--accent-fill); where
    // that token is out of reach (a Board's frame) the accent 86% or less toward black.
    // The exceptions, named: the Apps page's "make" card, a picture (a gradient that passes
    // through the accent); the composer's Send, an arrow and no words, which keeps the theme's own
    // blue even inside a chat (input-box.css); and the Ask Walnut side panel's New key, on the
    // panel's own amber, where white reads 5:1 or more.
    const KEPT = [
      'styles/apps-page.css: .apps-make',
      'styles/input-box.css: .wn-input-send',
      'styles/walnut-agent.css: .ask-walnut-drawer.is-panel .ask-walnut-drawer-new',
      'styles/walnut-agent.css: .ask-walnut-drawer.is-panel .ask-walnut-drawer-new:hover',
    ]
    const white = /(?:^|[;\s])color:\s*(?:var\(--(?:on-accent|wn-accent-fg)\b[^)]*\)|#fff(?:fff)?\b|white\b)/i
    const ACCENT = /var\(--(?:accent|accent-hover|walnut-accent|walnut-accent-strong|chat-hue-accent|wn-accent)\b(?!-)/
    /** A rule's fill, without the accents it takes 86% or less toward black. */
    const fillOf = (body: string): string => (body.match(/(?:^|[;\s])background(?:-color)?:\s*([^;]+)/)?.[1] ?? '')
      .replace(/color-mix\(in srgb, var\(--[\w-]+(?:, #[0-9a-f]{6})?\) (\d+)%, #000\)/gi, (whole, share) => (Number(share) <= 86 ? 'deepened' : whole))
    expect(whiteOn(white, (body) => ACCENT.test(fillOf(body)))).toEqual(KEPT)
    // The measure sees what it is for: the two forms found on 2026-12-05.
    expect(ACCENT.test(fillOf('background: var(--walnut-accent); color: var(--on-accent)'))).toBe(true)
    expect(ACCENT.test(fillOf('background: var(--btn-primary-fill, var(--accent)); color: var(--on-accent)'))).toBe(true)
    expect(ACCENT.test(fillOf('background: var(--accent-fill)'))).toBe(false)
    expect(ACCENT.test(fillOf('background: color-mix(in srgb, var(--wn-accent, #007aff) 86%, #000)'))).toBe(false)
    expect(ACCENT.test(fillOf('background: color-mix(in srgb, var(--wn-accent, #007aff) 95%, #000)'))).toBe(true)
    // The lighter accent of a link under the pointer is never a fill: in the dark theme it is
    // lighter than the accent, and white read 2.8:1 on it.
    expect(rules.filter((r) => /(?:^|[;\s])background(?:-color)?:[^;]*var\(--accent-hover\)/.test(r.body)).map((r) => r.at)).toEqual([])
    // The fill is used: a rename that leaves the rules on a token nobody declares fails here. The
    // count falls as a hand-drawn solid key becomes the family's (39 on 2026-12-10, when the diff
    // view's Rendered key lost its own fill; 24 on 2026-12-16, when thirteen main keys drawn by hand
    // became `btn btn-primary`), so the floor sits well under it.
    expect(rules.filter((r) => /var\(--accent-fill\)/.test(r.body)).length).toBeGreaterThanOrEqual(16)
  })

  it('no rule writes white on a state colour as it comes, and the words on one read 4.5:1 or more', () => {
    // The red count (badge.css) is the standard's own look and sets its colours through the
    // badge's tokens: it is not one of these rules. Two pictures are named, each a gradient that
    // passes through an amber: the Apps page's hero icon and the Org page's Main avatar.
    // White is also the page colour written as words (--bg is white in the light theme).
    const white = /(?:^|[;\s])color:\s*(?:var\(--(?:on-accent|wn-accent-fg|bg)\)|#fff(?:fff)?\b|white\b)/i
    // A state colour as it comes: its token, or its value written out. A wash (the colour at a
    // small share over the surface) is not a fill.
    const STATE = /var\(--(?:error|warning|success)\b(?!-)|#(?:ff3b30|ff453a|ff9500|ff9f0a|34c759|30d158)\b/i
    const fillOf = (body: string): string => (body.match(/(?:^|[;\s])background(?:-color)?:\s*([^;]+)/)?.[1] ?? '')
      .replace(/color-mix\(in srgb, var\(--(?:error|warning|success)\) (\d+)%, [^()]*(?:\([^()]*\))?[^()]*\)/g, (whole, share) => (Number(share) <= 40 ? 'wash' : whole))
    expect(whiteOn(white, (body) => STATE.test(fillOf(body))), 'red under white words is var(--error-fill); words on amber or green are var(--on-warning) / var(--on-success)').toEqual(['styles/apps-page.css: .apps-hero-icon', 'styles/org-page.css: .org-avatar.is-main'])
    // The measure sees the forms found on 2026-12-05: one rule, and a base rule with its state.
    expect(STATE.test(fillOf('background: var(--warning); color: var(--bg)'))).toBe(true)
    expect(STATE.test(fillOf('background: #FF3B30'))).toBe(true)
    expect(STATE.test(fillOf('background: var(--error-fill)'))).toBe(false)
    expect(STATE.test(fillOf('background: color-mix(in srgb, var(--error) 12%, transparent)'))).toBe(false)
    expect(subject('.camera-dock > .camera-hud.is-rec:hover')).toEqual(['.camera-hud', '.is-rec'])
    expect(subject('.pill:is(.ok, .warn)[data-x="a b"]::before')).toEqual(['.pill', '::before'])
    expect(subject('.pw-sort button.on')).toEqual(['button', '.on'])

    // The red under white words is the red confirm's own fill, and the red is one colour everywhere.
    const redFill = buttons.match(/--error-fill: (color-mix\(in srgb, var\(--error\) \d+%, var\(--btn-shade\)\));/)
    expect(redFill).not.toBeNull()
    expect([...new Set(all.filter((d) => d.name === '--error' || d.name === '--error-fill').map((d) => `${d.name} ${d.scope}`))].sort()).toEqual(['--error :root', '--error-fill :root'])
    for (const theme of THEMES) {
      expect(rootValue('--error-fill', theme)).toBe(redFill![1])
      const r = ratio(colour(rootValue('--on-accent', theme), theme), colour(rootValue('--error-fill', theme), theme))
      expect(r, `${theme}: white on --error-fill reads ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
    }

    // Amber and green: every surface that gives them a value (the page, a chat's grey, the cards
    // and the draft that take the hue back) gives their words one too, and the words read.
    for (const [state, words] of [['--warning', '--on-warning'], ['--success', '--on-success']] as const) {
      const scopes = [...new Set(all.filter((d) => d.name === state).map((d) => d.scope))].sort()
      expect(scopes.length, state).toBeGreaterThanOrEqual(4)
      expect([...new Set(all.filter((d) => d.name === words).map((d) => d.scope))].sort(), words).toEqual(scopes)
      for (const scope of scopes) {
        for (const theme of THEMES) {
          const r = ratio(colour(valueIn(scope, words, theme), theme), colour(valueIn(scope, state, theme), theme))
          expect(r, `${theme}, ${scope.slice(0, 50)}: ${words} on ${state} reads ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
        }
      }
      // White on it as it comes is what this replaced.
      expect(ratio([255, 255, 255], colour(rootValue(state, 'light'), 'light'))).toBeLessThan(3)
    }
  })
})
