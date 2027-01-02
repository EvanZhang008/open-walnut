/**
 * What he pressed last is kept by a weak reference.
 *
 * A module that keeps the element of a press keeps it until the next press. When that press closed a
 * chat, the button holds its whole column: about 1,400 DOM nodes stay in memory with their chat.
 * Found four times: utils/selection-echo.ts and utils/find-scope.ts (2026-11-09), the timer ring
 * (2026-12-26), components/sessions/jump-landing.ts (2026-12-27). A fifth, components/org/on-card.ts
 * (2027-01-01), kept it in an object beside its time. The browser check of the effect is
 * tests/e2e/browser/session-column-close-releases-dom.spec.ts; this one names the line.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const SRC = path.join(__dirname, '../../web/src')

/** Kept for a moment only, and let go by itself (or nothing of the page is in it). */
const CLEARED: Record<string, string> = {
  'components/sessions/chat-card-handled.tsx away': 'the cards of the chat out of his sight, as the browser says: each is let go as it is back in sight or leaves the page',
  'hooks/usePhoneOverlayHistory.ts lastPop': 'a popstate: its element is the window',
  'utils/code-block-actions.ts refits': 'emptied at the next frame of what left the page or was measured',
  'utils/composer-caret-keep.ts sent': 'the box a message was sent from: cleared by the next press, Tab or Escape, or a move of the focus',
  'utils/hidden-motion.ts started': 'emptied by the frame that reads it',
  'utils/resize-loop-witness.ts frame': 'the notes of one frame: emptied by the next',
  'utils/selection-guard.ts pointerDownTarget': 'cleared by pointerup, pointercancel and blur',
  'utils/truncation-peek.ts tipAt': 'cleared by the timer that reads it, or the next move of the pointer',
}

/** Whether `fn` is handed an event: the listener of an addEventListener call. */
function listens(fn: ts.Node): boolean {
  const call = fn.parent
  return ts.isCallExpression(call) && call.arguments[1] === fn && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'addEventListener'
}

/**
 * The module variables of a source that come to hold an event or its element as it is: assigned to the
 * variable or to a property of it, or put in a list, set or map it names; bare, in an object or a list,
 * or through a local name. What is only passed to a call (`new WeakRef(e.target)`, `inside(e.target)`)
 * is not held. Read over the syntax tree: as a pattern of one line it missed `{ on: e.target, at }`.
 */
function heldTargets(source: string, file = 'fake.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const kept = new Set<string>()
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) {
      const weak = !!d.initializer && ts.isNewExpression(d.initializer) && /^Weak(?:Map|Set)$/.test(d.initializer.expression.getText(sf))
      if (ts.isIdentifier(d.name) && !weak) kept.add(d.name.text)
    }
  }
  /** What `name` is at `from`: the nearest parameter or local of that name, or the module's own. */
  const declared = (name: string, from: ts.Node): ts.ParameterDeclaration | ts.VariableDeclaration | undefined => {
    for (let n: ts.Node | undefined = from.parent; n && !ts.isSourceFile(n); n = n.parent) {
      if (ts.isFunctionLike(n)) { const p = n.parameters.find((one) => one.name.getText(sf) === name); if (p) return p }
      if (ts.isBlock(n)) {
        for (const st of n.statements) {
          const d = ts.isVariableStatement(st) ? st.declarationList.declarations.find((one) => one.name.getText(sf) === name) : undefined
          if (d) return d
        }
      }
    }
    return undefined
  }
  const isEvent = (e: ts.Expression): boolean => {
    if (!ts.isIdentifier(e)) return false
    const d = declared(e.text, e)
    return !!d && ts.isParameter(d) && (/Event(?:<.*>)?$/.test(d.type?.getText(sf) ?? '') || listens(d.parent))
  }
  const holds = (e: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) return holds(e.expression)
    if (ts.isConditionalExpression(e)) return holds(e.whenTrue) || holds(e.whenFalse)
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.CommaToken) return holds(e.right)
      return (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) && (holds(e.left) || holds(e.right))
    }
    if (ts.isObjectLiteralExpression(e)) return e.properties.some((p) => (ts.isPropertyAssignment(p) && holds(p.initializer)) || (ts.isShorthandPropertyAssignment(p) && holds(p.name)))
    if (ts.isArrayLiteralExpression(e)) return e.elements.some(holds)
    if (ts.isPropertyAccessExpression(e)) return /^(?:target|currentTarget|relatedTarget)$/.test(e.name.text) && (ts.isIdentifier(e.expression) || isEvent(e.expression))
    if (!ts.isIdentifier(e)) return false
    if (isEvent(e)) return true
    const d = declared(e.text, e)
    return !!d && ts.isVariableDeclaration(d) && !!d.initializer && holds(d.initializer)
  }
  /** The module variable an assignment or a put lands in, if it is one. */
  const into = (e: ts.Expression): string | undefined => {
    let at = e
    while (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at) || ts.isNonNullExpression(at)) at = at.expression
    return ts.isIdentifier(at) && kept.has(at.text) && !declared(at.text, at) ? at.text : undefined
  }
  const held = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken].includes(n.operatorToken.kind) && holds(n.right)) {
      const name = into(n.left)
      if (name) held.add(name)
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(?:push|unshift|add|set)$/.test(n.expression.name.text) && n.arguments.some(holds)) {
      const name = into(n.expression.expression)
      if (name) held.add(name)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...held]
}

describe('an element pressed last is held weakly', () => {
  it('reads the shapes it must catch, and only those', () => {
    const at = (line: string) => heldTargets(`let last: EventTarget | null = null;\nconst on = (e: Event) => { ${line} };`)
    expect(at('last = e.target;')).toEqual(['last'])
    expect(at('if (e.isTrusted) { at = 1; last = e.target; }')).toEqual(['last'])
    expect(at('last = e.target as HTMLElement;')).toEqual(['last'])
    expect(at('last = e.target instanceof Node ? e.target : null;')).toEqual(['last'])
    expect(at('last = e.target ? new WeakRef(e.target) : null;')).toEqual([])
    expect(at('last = e.target instanceof Element ? new WeakRef(e.target) : null;')).toEqual([])
    expect(at('last = inside(e.target) ? null : 1;')).toEqual([])
    expect(at('const target = e.target;')).toEqual([])
    // Beside its time, in a list, through a local name, and the event itself.
    expect(at('last = { on: e.target, at: 1 };')).toEqual(['last'])
    expect(at('last = [e.target, 1];')).toEqual(['last'])
    expect(at('const t = e.target as Node; last = { t };')).toEqual(['last'])
    expect(at('last = e;')).toEqual(['last'])
    expect(at('last = { on: e.target ? new WeakRef(e.target) : null, at: 1 };')).toEqual([])
    expect(at('last = e.target === document;')).toEqual([])
    expect(at('let last; last = e.target;'), 'a local of the same name').toEqual([])
    expect(heldTargets('let last = null;\ndocument.addEventListener("wheel", (w) => { last = w; }, true);')).toEqual(['last'])
    expect(heldTargets('const state = { box: null };\nconst on = (e: Event) => { state.box = e.target; };')).toEqual(['state'])
    expect(heldTargets('const seen = new Set();\nconst on = (e: Event) => { seen.add(e.target); };')).toEqual(['seen'])
    expect(heldTargets('const seen = new WeakSet();\nconst on = (e: Event) => { seen.add(e.target); };')).toEqual([])
    expect(heldTargets('const seen = new Map();\nconst on = (e: Event) => { seen.set(e.type, 1); };')).toEqual([])
  })

  it('no module keeps an event\'s element, but the ones that let go of it', () => {
    const found = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => heldTargets(readFileSync(path.join(SRC, f), 'utf8'), f).map((name) => `${f.split(path.sep).join('/')} ${name}`))
    expect(found.sort(), 'keep it as new WeakRef(e.target), as utils/find-scope.ts does').toEqual(Object.keys(CLEARED).sort())
  })
})
