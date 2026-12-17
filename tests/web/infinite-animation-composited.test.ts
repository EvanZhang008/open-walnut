import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * An animation that runs without end moves only `transform` or `opacity`, which the compositor can
 * run without repainting. Anything else (background-position, box-shadow, a color) repaints its
 * layer every frame: the working line under every running session animated background-position
 * and WebKit repainted it about 90 times a second per visible line, in a Mac app page that reached
 * 2 GB (2026-11-09); a task link's working dot animated its color and Chromium's main thread spent
 * 259 to 372 ms of every second on it on a page at rest (2026-12-17). The ones below predate the
 * rule and sit on rare or short-lived surfaces; the dot's is kept for the engines that are not
 * Blink. Remove a name once it is converted.
 *
 * What this reads: the stylesheets of web/src. An endless animation is one that says `infinite`, or
 * a count of 100 runs or more, in its shorthand or in `animation-iteration-count` of the same rule,
 * written out or through a custom property; its keyframes may be `@-webkit-keyframes`. What it does
 * not read: an animation a script starts or a component sets as a style, an image that plays
 * itself, and what a composited animation costs (opacity and transform restyle their box on every
 * main frame too): the page at rest is measured in tests/e2e/browser/working-dots-idle.spec.ts.
 */
const KNOWN_REPAINTING: Record<string, string> = {
  'wf-stage-flow': 'the workflow graph page',
  'wf-stage-slide': 'the workflow graph page',
  'wn-phone-sync': 'the phone pairing screen',
}

/**
 * Kept for the engines that are not Blink: a task link's working dot animates its color in WebKit
 * and Firefox, as it did (web/src/styles/working-pulse.css). In Blink, where that animation was
 * measured, the dot is given a mask and the animation is turned off by the rule named here. The
 * name is allowed only while that rule is in the stylesheet.
 */
const KNOWN_OUTSIDE_BLINK: Record<string, { why: string; offInBlink: string }> = {
  'task-link-working-pulse': { why: 'a task link\'s working dot, in every engine but Blink', offInBlink: "html[data-rendering-engine='blink'] a.task-link[data-user-state='working']::before" },
}

const COMPOSITED = new Set(['transform', 'opacity', 'offset'])
/** A count of runs this high is an animation without end to whoever looks at the page. */
const ENDLESS_RUNS = 100
const WEB = path.resolve(__dirname, '../../web/src')

function cssFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    return e.isDirectory() ? cssFiles(full) : e.name.endsWith('.css') ? [full] : []
  })
}

interface Endless {
  /** Keyframes that run without end and animate something the compositor cannot run alone. */
  repainting: string[]
  /** Keyframes that run without end. */
  endless: string[]
  /** Declarations this test could not follow: an endless count with no animation named in its rule, a custom property nothing sets. */
  unread: string[]
}

/** The endless animations of `css` (stylesheet text), by the name of their keyframes. */
function endlessAnimations(css: string): Endless {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const props = new Map<string, Set<string>>()
  for (const m of text.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    const set = props.get(m[1]) ?? new Set<string>()
    for (const p of m[2].matchAll(/([a-z-]+)\s*:/g)) set.add(p[1])
    props.set(m[1], set)
  }
  // Every innermost block's declarations (a rule's; a keyframe's step holds none that matter here).
  const rules = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    declarations: m[2].replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, 'url()').split(';').map((d) => d.trim()).filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()] as [string, string]),
  }))
  // What each custom property is set to, anywhere: a var() stands for any of them.
  const custom = new Map<string, string[]>()
  for (const r of rules) for (const [p, v] of r.declarations) if (p.startsWith('--')) custom.set(p, [...(custom.get(p) ?? []), v])
  const unread: string[] = []
  /** `value` with each var() replaced by every value its property is given (and its fallback). */
  const expand = (value: string, where: string, depth = 0): string[] => {
    const m = value.match(/var\(\s*(--[\w-]+)\s*(?:,([^()]*(?:\([^()]*\)[^()]*)*))?\)/)
    if (!m) return [value]
    const values = [...(custom.get(m[1]) ?? []), ...(m[2] !== undefined ? [m[2].trim()] : [])]
    if (values.length === 0 || depth > 4) { unread.push(`${where}: ${m[1]} is set nowhere this test reads`); return [] }
    return values.flatMap((v) => expand(value.replace(m[0], v), where, depth + 1))
  }
  const withoutEnd = (value: string): boolean => /\binfinite\b/.test(value) || (value.match(/(?:^|[\s,])\d+(?:\.\d+)?(?=$|[\s,])/g) ?? []).some((n) => Number(n.replace(/[\s,]/g, '')) >= ENDLESS_RUNS)
  const names = (value: string): string[] => (value.match(/[\w-]+/g) ?? []).filter((w) => props.has(w))
  const endless = new Set<string>()
  for (const r of rules) {
    const of = (prop: string) => r.declarations.filter(([p]) => p === prop).flatMap(([, v]) => expand(v, `${r.selector} { ${prop} }`))
    const shorthands = of('animation').flatMap((v) => v.split(/,(?![^()]*\))/))
    const named = of('animation-name').flatMap(names)
    const counts = of('animation-iteration-count')
    // One animation of the shorthand that says so itself.
    for (const one of shorthands) if (withoutEnd(one)) for (const n of names(one)) endless.add(n)
    // The count on its own line makes every animation of its rule endless.
    if (counts.some(withoutEnd)) {
      const all = [...named, ...shorthands.flatMap(names)]
      for (const n of all) endless.add(n)
      if (all.length === 0) unread.push(`${r.selector} { animation-iteration-count }: no animation is named in the same rule`)
    }
  }
  const repainting = [...endless].filter((name) => [...props.get(name)!].some((p) => !COMPOSITED.has(p))).sort()
  return { repainting, endless: [...endless].sort(), unread }
}

/** The declarations of the rule in `css` whose selector is exactly `selector`, outside any media query; none when there is no such rule. */
function declarationsOf(css: string, selector: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === selector)
    .flatMap((m) => m[2].replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, 'url()').split(';').map((d) => d.trim().replace(/\s*:\s*/, ': ')).filter(Boolean))
}

const ADVICE = 'an animation without end that animates anything but transform or opacity repaints every frame. Before adding one, measure what it costs a page at rest in both engines (tests/e2e/browser/working-dots-idle.spec.ts): a composited one is not free either'

describe('infinite animations', () => {
  it('move only transform or opacity', () => {
    const css = cssFiles(WEB).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    const read = endlessAnimations(css)
    expect(read.endless.length).toBeGreaterThan(20)
    expect(read.unread, 'write an endless animation so this test can read it: its name and its count in one rule, its custom property set in a stylesheet').toEqual([])
    expect(read.repainting, ADVICE).toEqual([...Object.keys(KNOWN_REPAINTING), ...Object.keys(KNOWN_OUTSIDE_BLINK)].sort())
    // The one kept for the other engines is turned off where it was measured to cost the main thread.
    for (const [name, { offInBlink }] of Object.entries(KNOWN_OUTSIDE_BLINK)) {
      expect(declarationsOf(css, offInBlink), `${name} is allowed only while Blink is told not to run it: ${offInBlink} { animation: none }`).toContain('animation: none')
    }
  })

  it('the rule that turns an animation off for Blink is read where it is, and missed where it is not', () => {
    const off = "html[data-rendering-engine='blink'] .dot"
    expect(declarationsOf(`.dot { animation: glow 1s infinite; } ${off} { animation: none; mask: url("a;b") }`, off)).toEqual(['animation: none', 'mask: url()'])
    expect(declarationsOf('.dot { animation: glow 1s infinite; }', off)).toEqual([])
    // Under a media query alone it does not hold for every page.
    expect(declarationsOf(`@media (min-width: 600px) { ${off} { animation: none; } }`, off)).toEqual([])
    // A list that names another selector too is another rule.
    expect(declarationsOf(`${off}, .other { animation: none; }`, off)).toEqual([])
  })

  // Each way of writing an endless animation that repaints is read as one (each of these is red in
  // the test above, were it in a stylesheet).
  const GLOW = '@keyframes glow { 50% { box-shadow: 0 0 4px red; } }'
  it.each<[string, string]>([
    ['the shorthand', `.x { animation: glow 1s infinite; } ${GLOW}`],
    ['its name and its count on lines of their own', `.x { animation-name: glow; animation-duration: 2s; animation-iteration-count: infinite; } ${GLOW}`],
    ['a shorthand with the count on a line of its own', `.x { animation: glow 2s ease-in-out; animation-iteration-count: infinite; } ${GLOW}`],
    ['keyframes with the -webkit- prefix', '.x { animation: glow 1s infinite; } @-webkit-keyframes glow { to { box-shadow: 0 0 4px red; } }'],
    ['a custom property', `.x { --pulse: glow 1s infinite; animation: var(--pulse); } ${GLOW}`],
    ['a custom property for the count alone', `:root { --runs: infinite; } .x { animation: glow 1s var(--runs); } ${GLOW}`],
    ['a custom property with a fallback', `.x { animation: var(--unset, glow 1s infinite); } ${GLOW}`],
    ['a count so high it never ends for the person looking', `.x { animation: glow 1s 100000; } ${GLOW}`],
    ['the second animation of a list', `.x { animation: fade 1s 1, glow 1s infinite; } @keyframes fade { to { opacity: 0; } } ${GLOW}`],
    ['a rule inside a media query', `@media (min-width: 600px) { .x { animation: glow 1s infinite; } } ${GLOW}`],
  ])('an endless animation that repaints is seen when written as %s', (_, css) => {
    const read = endlessAnimations(css)
    expect(read.unread).toEqual([])
    expect(read.repainting).toEqual(['glow'])
  })

  it.each<[string, string]>([
    ['a count on a line of its own in a rule that names no animation', '.x.on { animation-iteration-count: infinite; } .x { animation-name: glow; } @keyframes glow { 50% { box-shadow: 0 0 4px red; } }'],
    ['a custom property no stylesheet sets', '.x { animation: var(--from-a-script); } @keyframes glow { 50% { box-shadow: 0 0 4px red; } }'],
  ])('%s is refused: this test cannot tell what runs', (_, css) => {
    expect(endlessAnimations(css).unread).toHaveLength(1)
  })

  it.each<[string, string]>([
    ['an endless animation of opacity', '.x { animation: fade 2s infinite; } @keyframes fade { 50% { opacity: 0.5; } }'],
    ['a repainting animation that runs three times', '.x { animation: glow 0.3s 3; } @keyframes glow { 50% { box-shadow: 0 0 4px red; } }'],
    ['a repainting animation that runs once, with a delay in seconds', '.x { animation: glow 0.3s 1.5s; } @keyframes glow { 50% { box-shadow: 0 0 4px red; } }'],
    ['an animation that is none', '.x { animation: none; } @keyframes glow { 50% { box-shadow: 0 0 4px red; } }'],
  ])('%s passes', (_, css) => {
    expect(endlessAnimations(css)).toMatchObject({ repainting: [], unread: [] })
  })
})
