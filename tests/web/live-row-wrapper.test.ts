/**
 * The reader anchor tells a live row's wrapper from a row by its class, never by its style
 * (web/src/components/sessions/reader-anchor.ts LIVE_ROW_CLASS): asking a row's style right after
 * the commit that added it has the browser work out all that commit changed (2026-12-14, WebKit, Org
 * > Home: one forced layout in the switch for each row added). The class stands for the style only
 * while the three agree, so they come from one name:
 *   - the chat draws the wrapper with that class (SessionChatHistory.tsx), and no source names the
 *     class by a string of its own;
 *   - the stylesheet's rules for the wrapper itself give it `display: contents`, and nothing else.
 * Renamed in one place, or given a box of its own, the wrapper fails here, and so do the browser specs
 * that look for it by that class (named in E2E_NAMING) once it is renamed without them. A row the
 * anchor takes for a wrapper, or a wrapper it takes for a row, is in tests/web/reader-anchor.test.ts;
 * the stylesheet as the browser applies it (every row with no box is a wrapper, and no row in a
 * wrapper is without one) is checked in tests/e2e/browser/mid-stream-message.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { LIVE_ROW_CLASS } from '../../web/src/components/sessions/reader-anchor'

const WEB_SRC = path.resolve(__dirname, '../../web/src')
const E2E = path.resolve(__dirname, '../e2e')
/** The browser specs that look for the live row's wrapper by its class, as written in them (all of
 *  them: a new one joins the list, and a rename that leaves them behind fails). */
const E2E_NAMING = [
  'browser/codex-recovery.spec.ts',
  'browser/codex-status-parity.spec.ts',
  'browser/ghost-run-merge.spec.ts',
  'browser/mid-stream-message.spec.ts',
  'browser/session-live-turn-fold.spec.ts',
  'browser/session-neighbor-fold.spec.ts',
  'browser/session-outline-window.spec.ts',
  'browser/session-status-store.spec.ts',
  'browser/stream-disclosure-handover.spec.ts',
  'browser/streaming-block-vanish.spec.ts',
  'browser/turn-fold-matrix-cases.ts',
]
/** The class as a word of its own: in a selector, a class list or a string. */
const named = new RegExp(`(?<![\\w-])${LIVE_ROW_CLASS}(?![\\w-])`)

function files(dir: string, ext: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p, ext) : ext.test(p) ? [p] : []
  })
}

/** Split at the commas of a selector list, not those inside :is(), :not() and the like. */
function selectorList(selector: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (ch === ',' && depth === 0) { out.push(selector.slice(from, i).trim()); from = i + 1 }
  }
  out.push(selector.slice(from).trim())
  return out
}

/** The last compound of a selector: the element it styles (after its last combinator outside
 *  parens and brackets). */
function subject(selector: string): string {
  let depth = 0
  let from = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (depth === 0 && /[\s>+~]/.test(ch!)) from = i + 1
  }
  return selector.slice(from)
}

/** A compound without its :not(...) and :has(...), each with all its parens: what they name is
 *  some other element, not the one it styles. */
function ownPart(compound: string): string {
  let out = ''
  for (let i = 0; i < compound.length; i++) {
    const m = /^:(?:not|has)\(/.exec(compound.slice(i))
    if (!m) { out += compound[i]; continue }
    let depth = 0
    let j = i + m[0].length - 1
    for (; j < compound.length; j++) {
      if (compound[j] === '(') depth++
      else if (compound[j] === ')' && --depth === 0) break
    }
    i = j
  }
  return out
}

/** Each rule of a stylesheet that styles the wrapper itself and sets its display: its selector and
 *  the value (the last it sets; an !important one before a later plain one is not told apart, which
 *  the browser check in mid-stream-message.spec.ts sees). */
function displaysIn(stylesheet: string): Array<{ selector: string; display: string }> {
  const ofClass = new RegExp(`\\.${LIVE_ROW_CLASS}(?![\\w-])`)
  const css = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Array<{ selector: string; display: string }> = []
  // A rule's selector and body; an at-rule's own head ends at its `{`, so the rules inside it are read.
  const re = /([^{}]+)\{([^{}]*)\}/g
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const selector = m[1]!.trim().replace(/\s+/g, ' ')
    // Its own element: the class in the subject, outside a :not() or a :has().
    const own = selectorList(selector).filter((s) => ofClass.test(ownPart(subject(s))))
    const display = [...m[2]!.matchAll(/(?:^|;)\s*display\s*:\s*([^;]+)/g)].at(-1)
    if (own.length > 0 && display) out.push({ selector: own.join(', '), display: display[1]!.replace(/!\s*important/i, '').trim() })
  }
  return out
}

/** Every rule in web/src that styles the wrapper itself and sets its display: file and selector, the value. */
function wrapperDisplays(): Array<{ at: string; display: string }> {
  return files(WEB_SRC, /\.css$/).flatMap((f) => displaysIn(fs.readFileSync(f, 'utf8')).map((r) => ({ at: `${path.relative(WEB_SRC, f)} ${r.selector}`, display: r.display })))
}

describe('a live row\'s wrapper is told by one class, which the stylesheet draws with no box', () => {
  it('the stylesheet gives the wrapper itself display: contents and no other display', () => {
    const rules = wrapperDisplays()
    expect(rules.map((r) => r.at), `no rule for .${LIVE_ROW_CLASS} itself sets its display`).not.toEqual([])
    expect(rules.filter((r) => r.display !== 'contents').map((r) => `${r.at}: display ${r.display}`), 'a rule gives the live row\'s wrapper a box of its own: the reader anchor (LIVE_ROW_CLASS) would watch its rows and never it').toEqual([])
  })

  it('the stylesheet is read as the browser takes it (invented rules)', () => {
    const c = `.${LIVE_ROW_CLASS}`
    expect(displaysIn(`
      .a ${c} { display: block; display: contents !important; }
      .session-history:has(> ${c}) { display: flex; }
      ${c} > :empty { display: none; }
      .x:not(${c}) { display: block; }
      .y:has(> .z:not(${c})) { display: grid; }
      .b ${c}[data-x="a, b"], .y { display: grid; }
      @media (max-width: 1px) { ${c}.wide { display: block; } }
      ${c} { color: red; }
    `)).toEqual([
      { selector: `.a ${c}`, display: 'contents' },
      { selector: `.b ${c}[data-x="a, b"]`, display: 'grid' },
      { selector: `${c}.wide`, display: 'block' },
    ])
  })

  it('the chat draws the wrapper with that class, and no source names the class by a string of its own', () => {
    const chat = fs.readFileSync(path.join(WEB_SRC, 'components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(chat, 'the live row\'s wrapper is drawn with LIVE_ROW_CLASS').toMatch(/<div key=\{`live:\$\{key\}`\}[^>]*\bclassName=\{LIVE_ROW_CLASS\}/)
    const naming = files(WEB_SRC, /\.tsx?$/).filter((f) => named.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(WEB_SRC, f))
    expect(naming, 'only LIVE_ROW_CLASS names the live row\'s class').toEqual(['components/sessions/reader-anchor.ts'])
  })

  it('the browser specs that look for the wrapper by its class name it as LIVE_ROW_CLASS is, all of them listed', () => {
    const naming = files(E2E, /(?<!\.local\.spec)\.ts$/).filter((f) => named.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(E2E, f)).sort()
    expect(naming, `the browser specs that name the live row's wrapper by its class (LIVE_ROW_CLASS is ${LIVE_ROW_CLASS}): a spec left on an old name drops out, a new one joins E2E_NAMING`).toEqual(E2E_NAMING)
  })
})
