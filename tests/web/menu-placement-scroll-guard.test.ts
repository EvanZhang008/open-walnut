/**
 * Guard: every box useMenuPlacement places can scroll (2026-11-30, the machine menu of a plugin's
 * "Runs on" row: capped by the window, it had no overflow rule, so its last rows were cut off and
 * the keyboard could not bring them into view).
 *
 * useMenuPlacement measures a menu and caps it with `maxHeight` for the room beside its key; its
 * contract (hooks/useMenuPlacement.ts) is that the box then scrolls: `overflow-y: auto` on the box,
 * or a scrolling list inside it that the box hands its height to. Without either, everything past
 * the cap is cut off and out of reach. A box that sets `overflow: hidden` to clip its own corners
 * cuts its rows just the same.
 *
 * The class, enumerated from the source: every element whose `style` is built from a
 * useMenuPlacement result (menuPlacementStyle(placement), or the placement's own fields). Each
 * scrolls by its inline style, by a stylesheet rule whose subject is one of its classes, or by the
 * inner list named in INNER_SCROLL (checked the same way). A file that places a box this scan cannot
 * find fails too, so no member goes unseen.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { scanCss, splitTopLevel, walk } from './css-scan'

const WEB_SRC = join(__dirname, '../../web/src')
const rel = (f: string) => relative(WEB_SRC, f)

/** Boxes that scroll through a list inside them, the class of that list, with why. */
const INNER_SCROLL: Record<string, { inner: string; why: string }> = {
  'components/sessions/LatestUpdatePopover.tsx': { inner: 'latest-update-body', why: 'a flex column: its header stays, the update below it scrolls' },
  'components/sessions/EngineSettingsPopover.tsx': { inner: 'engine-settings-popover-rows', why: 'a flex column: header and footer stay, the rows area is the one scroller' },
  'components/sessions/SessionPathSelector.tsx': { inner: 'sps-path-list', why: 'a flex column of a fixed height: the host tabs, the path field and the footer stay, the list scrolls' },
  'components/artifacts/ArtifactHead.tsx': { inner: 'artifact-rows', why: 'a flex column: the head and the Add field stay, the artifacts scroll' },
  'components/tasks/FilterMenu.tsx': { inner: 'fb-menu-body', why: 'a flex column: its search stays on top, the body scrolls' },
  'components/tasks/FilterChipMenu.tsx': { inner: 'fb-list-rows', why: 'a flex column: its search stays on top, the values scroll' },
}

const decls = walk(WEB_SRC, ['.css']).flatMap((f) => scanCss(rel(f), readFileSync(f, 'utf8')))

/** The last compound of a selector: the element the rule styles. */
function subject(selector: string): string {
  let depth = 0
  let cut = 0
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~')) cut = i + 1
  }
  return selector.slice(cut)
}

const hasClass = (compound: string, cls: string) => new RegExp(`\\.${cls.replace(/[-]/g, '\\-')}(?![\\w-])`).test(compound)

/** A stylesheet declaration of `prop` matching `value` on a rule whose subject carries `cls`. */
function classSets(cls: string, prop: RegExp, value: RegExp): boolean {
  return decls.some((d) => prop.test(d.prop) && value.test(d.value)
    && d.selectors.some((s) => splitTopLevel(s).some((one) => hasClass(subject(one), cls))))
}

/** A stylesheet rule whose subject carries `cls` lets it scroll (overflow or overflow-y: auto or scroll). */
export function classScrolls(cls: string): boolean {
  return classSets(cls, /^overflow(-y)?$/, /\b(auto|scroll)\b/)
}

/** A flex column hands its capped height to the child that scrolls. */
const flexColumn = (classes: string[]) => classes.some((c) => classSets(c, /^display$/, /\bflex\b/)) && classes.some((c) => classSets(c, /^flex-direction$/, /\bcolumn\b/))

export interface PlacedBox { file: string; line: number; classes: string[]; inlineScroll: boolean }

/**
 * Every box a file caps with a useMenuPlacement result: a JSX element whose `style` carries the
 * placement's maxHeight (menuPlacementStyle, `maxHeight`, the `--menu-max-height` variable, or a
 * spread of the placement), or one whose ref a script hands `style.maxHeight`. `refs`: elements
 * whose style reads a placement at all (a tip placed by its top and right alone is never capped).
 */
export function placedBoxes(file: string, text: string, constOf: (name: string) => string | undefined): { uses: boolean; refs: number; boxes: PlacedBox[] } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  /** Names bound to a placement, or to a value built from one, with what they were built from. */
  const derived = new Map<string, string>()
  let uses = false
  const fromPlacement = (n: ts.Node): boolean => {
    let found = false
    const visit = (m: ts.Node) => {
      if (found) return
      if (ts.isCallExpression(m) && /^(useMenuPlacement|menuPlacementStyle)$/.test(m.expression.getText())) found = true
      else if (ts.isIdentifier(m) && derived.has(m.text)) found = true
      else ts.forEachChild(m, visit)
    }
    visit(n)
    return found
  }
  for (let round = 0; round < 3; round++) {
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && n.expression.getText() === 'useMenuPlacement') uses = true
      if (ts.isVariableDeclaration(n) && n.initializer && fromPlacement(n.initializer)) {
        const from = n.initializer.getText()
        if (ts.isIdentifier(n.name)) derived.set(n.name.text, from)
        else for (const el of n.name.elements) if (ts.isBindingElement(el) && ts.isIdentifier(el.name)) derived.set(el.name.text, el.propertyName?.getText() ?? el.name.text)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  /** A style's text with the text of every placement-built name it reads (so `style={s}` reads as what s holds). */
  const expand = (n: ts.Node): string => {
    const parts = [n.getText()]
    const seen = new Set<string>()
    const visit = (m: ts.Node) => {
      if (ts.isIdentifier(m) && derived.has(m.text) && !seen.has(m.text)) { seen.add(m.text); parts.push(derived.get(m.text)!) }
      ts.forEachChild(m, visit)
    }
    visit(n)
    return parts.join('\n')
  }
  const spreadsPlacement = (n: ts.Node): boolean => {
    let found = false
    const visit = (m: ts.Node) => {
      if (ts.isSpreadAssignment(m) && ts.isIdentifier(m.expression) && derived.get(m.expression.text)?.startsWith('useMenuPlacement(')) found = true
      ts.forEachChild(m, visit)
    }
    visit(n)
    return found
  }
  const capped = (styleText: string, n: ts.Node) => /menuPlacementStyle\(|\bmaxHeight\b|--menu-max-height/.test(styleText) || spreadsPlacement(n)
  // Refs a script caps by hand: `<x>.style.maxHeight = ...`, `<x>` a ref's `.current` (or a name holding it).
  const scriptCapped = new Set<string>()
  const refOf = new Map<string, string>()
  const walkAll = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isPropertyAccessExpression(n.initializer) && n.initializer.name.text === 'current') refOf.set(n.name.text, n.initializer.expression.getText())
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /\.style\.maxHeight$/.test(n.left.getText())) {
      const target = n.left.getText().replace(/\.style\.maxHeight$/, '')
      scriptCapped.add(target.replace(/\.current$/, ''))
    }
    ts.forEachChild(n, walkAll)
  }
  walkAll(sf)
  const cappedRefs = new Set([...scriptCapped].map((t) => refOf.get(t) ?? t))
  const boxes: PlacedBox[] = []
  let refs = 0
  const classesOf = (attrs: ts.JsxAttribute[]) => {
    const classAttr = attrs.find((a) => a.name.getText() === 'className')
    const classes: string[] = []
    const take = (str: string) => { for (const c of str.split(/\s+/)) if (/^[a-zA-Z][\w-]*$/.test(c)) classes.push(c) }
    const read = (m: ts.Node) => {
      if (ts.isStringLiteral(m) || ts.isNoSubstitutionTemplateLiteral(m)) take(m.text)
      else if (ts.isTemplateHead(m) || ts.isTemplateMiddle(m) || ts.isTemplateTail(m)) take(m.text)
      else if (ts.isIdentifier(m) && /^[A-Z][A-Z0-9_]*$/.test(m.text)) { const v = constOf(m.text); if (v) take(v) }
      ts.forEachChild(m, read)
    }
    if (classAttr?.initializer) read(classAttr.initializer)
    return classes
  }
  const visit = (n: ts.Node) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const attrs = n.attributes.properties.filter((p): p is ts.JsxAttribute => ts.isJsxAttribute(p))
      const style = attrs.find((a) => a.name.getText() === 'style')
      const expr = style?.initializer && ts.isJsxExpression(style.initializer) ? style.initializer.expression : undefined
      const ref = attrs.find((a) => a.name.getText() === 'ref')?.initializer
      const refName = ref && ts.isJsxExpression(ref) && ref.expression ? ref.expression.getText() : undefined
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1
      if (expr && fromPlacement(expr)) {
        refs += 1
        const styleText = expand(expr)
        if (capped(styleText, expr)) {
          // An overflow the style sets itself (overflowY: 'auto').
          boxes.push({ file, line, classes: classesOf(attrs), inlineScroll: /\boverflow(Y)?\s*:\s*['"](auto|scroll)['"]/.test(styleText) })
        }
      } else if (refName && cappedRefs.has(refName)) {
        refs += 1
        boxes.push({ file, line, classes: classesOf(attrs), inlineScroll: false })
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { uses, refs, boxes }
}

const SOURCES = walk(WEB_SRC, ['.tsx', '.ts']).filter((f) => !f.endsWith('.d.ts'))
const TEXT = new Map(SOURCES.map((f) => [f, readFileSync(f, 'utf8')]))
/** A class-name constant's value, from its own file first, else from any file that exports it. */
function constIn(file: string) {
  return (name: string): string | undefined => {
    const re = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*['"\`]([^'"\`]+)['"\`]`)
    const own = re.exec(TEXT.get(file) ?? '')
    if (own) return own[1]
    for (const t of TEXT.values()) { const m = re.exec(t); if (m) return m[1] }
    return undefined
  }
}

const HOOK = join(WEB_SRC, 'hooks/useMenuPlacement.ts')
const scans = SOURCES.filter((f) => f !== HOOK && f.endsWith('.tsx')).map((f) => ({ file: rel(f), ...placedBoxes(rel(f), TEXT.get(f)!, constIn(f)) }))

describe('every box useMenuPlacement places can scroll', () => {
  it('the scan sees the menus it guards', () => {
    expect(scans.filter((s) => s.uses).length).toBeGreaterThan(60)
    expect(scans.flatMap((s) => s.boxes).length).toBeGreaterThan(60)
  })

  it('a file that uses the hook places a box the scan finds', () => {
    expect(scans.filter((s) => s.uses && s.refs === 0).map((s) => s.file)).toEqual([])
  })

  it('each placed box scrolls: an overflow of its own, a rule on one of its classes, or a listed inner list', () => {
    const cut = scans.flatMap((s) => s.boxes).filter((b) => {
      if (b.inlineScroll || b.classes.some(classScrolls)) return false
      const inner = INNER_SCROLL[b.file]
      return !(inner && classScrolls(inner.inner) && flexColumn(b.classes))
    }).map((b) => `${b.file}:${b.line} [${b.classes.join(' ')}]`)
    expect(cut, 'give the box overflow-y: auto (or name its scrolling inner list in INNER_SCROLL, with why)').toEqual([])
  })

  it('INNER_SCROLL names only boxes that need it', () => {
    for (const [file, { inner }] of Object.entries(INNER_SCROLL)) {
      const boxes = scans.find((s) => s.file === file)?.boxes ?? []
      expect(boxes.length, `${file} places no box`).toBeGreaterThan(0)
      expect(boxes.some((b) => !b.inlineScroll && !b.classes.some(classScrolls)), `${file} scrolls by itself: drop its entry`).toBe(true)
      expect(classScrolls(inner), `${file}: .${inner} does not scroll`).toBe(true)
      expect(boxes.every((b) => flexColumn(b.classes)), `${file}: the box is no flex column, so .${inner} never gets its height`).toBe(true)
    }
  })

  it('the scan reads what it says', () => {
    const one = (src: string) => placedBoxes('x.tsx', src, () => 'from-const').boxes
    expect(one('const p = useMenuPlacement(open, a, b); return <div className="m wn-menu" style={menuPlacementStyle(p)} />')).toEqual([{ file: 'x.tsx', line: 1, classes: ['m', 'wn-menu'], inlineScroll: false }])
    expect(one('const p = useMenuPlacement(open, a, b); const s = { ...menuPlacementStyle(p), overflowY: "auto" }; return <div style={s} />')[0]!.inlineScroll).toBe(true)
    expect(one('const { maxHeight } = useMenuPlacement(open, a, b); return <div className={MENU_CLASS} style={{ maxHeight }} />')[0]!.classes).toEqual(['from-const'])
    expect(one('return <div style={{ top: 1 }} />')).toEqual([])
    // Placed by its top and right alone: never capped, so not a member.
    expect(one('const p = useMenuPlacement(open, a, b); return <div className="tip" style={p ? { top: p.top, right: p.right } : {}} />')).toEqual([])
    // A spread of the placement carries its maxHeight.
    expect(one('const p = useMenuPlacement(open, a, b); return <div className="pill" style={{ position: "fixed", ...p }} />')[0]!.classes).toEqual(['pill'])
    // A box a script caps through its ref.
    expect(one('const p = useMenuPlacement(open, a, menuRef); const place = () => { const menu = menuRef.current; menu.style.maxHeight = `${p.maxHeight}px` }; return <Bubble ref={menuRef} className="bubble" />')[0]!.classes).toEqual(['bubble'])
    expect(subject('.a .b > .c:hover')).toBe('.c:hover')
    expect(hasClass('.machine-picker-menu', 'machine-picker')).toBe(false)
  })
})
