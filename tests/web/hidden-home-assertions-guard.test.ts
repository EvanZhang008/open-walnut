/**
 * A browser spec that leaves Home for another page never asks an element of Home toBeHidden().
 * Home stays mounted behind the other pages, moved off the window by a transform (38a8993d8,
 * web/src/utils/home-away.ts), and Playwright counts any element with a box as visible: such an
 * assertion fails on every run. 2026-12-12, Nightly extra tests run 49036005121:
 * unified-update-notice.spec.ts:179 asked a Home composer hidden after a click to Settings; the
 * change moved the specs the land check runs to expectNotShown and missed this one, which runs
 * only in the nightly. This reads each spec with TypeScript's parser and, in each test, after a
 * click on a rail link to a page other than Home (and until a click back to Home), names each
 * toBeHidden() whose locator comes from Home's session column or task navigation.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const DIR = path.resolve(import.meta.dirname, '..', 'e2e', 'browser')

/** Locator text that names a part of Home. */
const HOME_PART = /main-page-session-column|#home-task-navigation|\bsessionColumn\(|\bhomeToolbar\(|\bhomeNavigation\(/
/** A rail link: group 1 is its path ('/' is Home). */
const RAIL_LINK = /sidebar-nav a\[href\^?="([^"]*)"\]/

/** Each `const x = <expr>` in the file, by name, so a locator held in a variable is read through it. */
function bindings(sf: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>()
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) out.set(n.name.text, n.initializer)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/**
 * The expression's text, then the text each identifier in it was bound to (a few levels), so
 * `box.locator('textarea')` reads with `col(page).locator(...)` and the column's selector. Only
 * identifier nodes are looked up: the words inside a string (a selector's `a` or `href`) never are.
 */
function expand(node: ts.Node, sf: ts.SourceFile, names: Map<string, ts.Node>, depth = 0): string {
  const parts = [node.getText(sf)]
  if (depth >= 4) return parts[0]
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && names.has(n.text) && names.get(n.text) !== node) parts.push(expand(names.get(n.text)!, sf, names, depth + 1))
    ts.forEachChild(n, visit)
  }
  visit(node)
  return parts.join('\n')
}

function findings(file: string): string[] {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const names = bindings(sf)
  const out: string[] = []
  // Each call in source order; `away` is reset per test body.
  const scan = (body: ts.Node): void => {
    let away = false
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        ts.forEachChild(n, visit)
        const callee = n.expression.getText(sf)
        if (/\.click$/.test(callee)) {
          const link = RAIL_LINK.exec(expand(n.expression, sf, names))
          if (link) away = !(link[1] === '/' || link[1] === '')
        }
        // Back from the page it went to: Home again, as far as this reads.
        if (/\.goBack$/.test(callee)) away = false
        // expect(<locator>).toBeHidden(), expect(<locator>).not.toBeVisible(), expect.soft(...) the same
        const matcher = ts.isPropertyAccessExpression(n.expression) ? n.expression : null
        const hidden = matcher && (matcher.name.text === 'toBeHidden'
          || (matcher.name.text === 'toBeVisible' && ts.isPropertyAccessExpression(matcher.expression) && matcher.expression.name.text === 'not'))
        if (away && matcher && hidden) {
          const target = matcher.name.text === 'toBeHidden' ? matcher.expression : (matcher.expression as ts.PropertyAccessExpression).expression
          if (ts.isCallExpression(target) && /^expect(\.soft)?$/.test(target.expression.getText(sf)) && target.arguments[0]) {
            if (HOME_PART.test(expand(target.arguments[0], sf, names))) {
              const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf))
              out.push(`${path.basename(file)}:${line + 1}`)
            }
          }
        }
        return
      }
      ts.forEachChild(n, visit)
    }
    visit(body)
  }
  const tests = (n: ts.Node): void => {
    // test(...), test.only(...) and the like; a test.describe(...) body holds tests of its own.
    if (ts.isCallExpression(n) && /^test(\.(?!describe)\w+)?$/.test(n.expression.getText(sf))) {
      const fn = n.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a))
      if (fn) { scan(fn); return }
    }
    ts.forEachChild(n, tests)
  }
  tests(sf)
  return out
}

const specs = fs.readdirSync(DIR).filter((f) => f.endsWith('.spec.ts')).map((f) => path.join(DIR, f))

describe('specs never ask an element of hidden Home toBeHidden', () => {
  it('reads the specs', () => {
    expect(specs.length).toBeGreaterThan(200)
  })

  it('no spec asks a part of Home toBeHidden after leaving Home (use expectNotShown)', () => {
    expect(specs.flatMap(findings)).toEqual([])
  })

  it('catches the shape that failed in the nightly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-home-guard-'))
    try {
      const file = path.join(dir, 'x.spec.ts')
      fs.writeFileSync(file, [
        "const col = (page) => page.locator('.main-page-session-column [data-session-id=\"s\"]')",
        "test('t', async ({ page }) => {",
        "  const box = col(page).locator('.session-panel-input')",
        "  await expect(box.locator('textarea')).toBeHidden()",
        "  await page.locator('.sidebar-nav a[href^=\"/settings\"]').click()",
        "  await expect(box.locator('textarea')).toBeHidden()",
        "  await page.locator('.sidebar-nav a[href=\"/\"]').click()",
        "  await expect(box.locator('textarea')).toBeHidden()",
        "  await expect(page.locator('.settings-x')).toBeHidden()",
        "  await page.locator('.sidebar-nav a[href=\"/notes\"]').click()",
        "  await expect.soft(box).not.toBeVisible()",
        '})',
        // A file-wide `a` or `href` never rewrites the rail link's selector.
        "for (const a of [1]) { const href = a }",
        "test.describe('d', () => {",
        "  test('u', async ({ page }) => {",
        "    await page.locator('.sidebar-nav a[href^=\"/settings\"]').click()",
        "    await expect(page.locator('#home-task-navigation')).toBeHidden()",
        "  })",
        "  test('v', async ({ page }) => {",
        "    await expect(page.locator('#home-task-navigation')).toBeHidden()",
        "  })",
        '})',
      ].join('\n'))
      expect(findings(file)).toEqual(['x.spec.ts:6', 'x.spec.ts:11', 'x.spec.ts:17'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
