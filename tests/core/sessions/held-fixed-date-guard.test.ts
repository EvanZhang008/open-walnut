/**
 * A test that holds a note at a fixed date and reads it back through the held list pins the clock.
 * The list leaves out an item past its age (HOLD_MAX_MS, 3 days by the real clock), so a test whose
 * items are held at a date written in it passes until 3 days after that date and fails from then on:
 * 2026-12-13, the deep test of main blamed an unrelated land for
 * tests/web/routes/session-held-notes.test.ts, whose T0 was 2026-12-10T04:22Z. This reads each test
 * file with TypeScript's parser and, in each test, names a hold call whose time comes from a written
 * date (Date.parse('2026-...') or a name bound to one) when the same test reads the held list and
 * neither it nor a beforeEach of the file pins the clock (vi.useFakeTimers or vi.setSystemTime).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const SKIP_DIRS = new Set(['node_modules', 'fixtures', 'test-results'])

/** The calls that put an item on hold, and the reads that drop one past its age. */
const HOLD = /^(holdQuietNote|holdRidingNotice|holdBelowNotice|holdFoldedNotice|holdNotice)$/
const READERS = /^(listHeldNotes|pendingHeldNotices)$/
const ROUTE = /\/held-notes\b/
const PIN = /\bvi\.(useFakeTimers|setSystemTime)\(/
const WRITTEN_DATE = /(Date\.parse|new Date)\(\s*['"`]\d{4}-\d\d-\d\d|Date\.UTC\(\s*\d{4}/

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : files(p)
    return /\.test\.ts$/.test(e.name) ? [p] : []
  })
}

/** Names bound to an expression whose text holds a written date, read through other names a few levels. */
function datedNames(sf: ts.SourceFile): Set<string> {
  const inits = new Map<string, ts.Node>()
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) inits.set(n.name.text, n.initializer)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  const dated = new Set<string>()
  for (let round = 0; round < 4; round++) {
    for (const [name, init] of inits) if (!dated.has(name) && isDated(init, sf, dated)) dated.add(name)
  }
  return dated
}

function isDated(node: ts.Node, sf: ts.SourceFile, dated: Set<string>): boolean {
  if (WRITTEN_DATE.test(node.getText(sf))) return true
  let hit = false
  const visit = (n: ts.Node): void => {
    if (hit) return
    if (ts.isIdentifier(n) && dated.has(n.text)) { hit = true; return }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return hit
}

/**
 * Where the test reads the held list by the real clock: the route (it reads Date.now), or a reader
 * called with no `now` of its own (a second argument pins that read). A hold counts only before one.
 */
function realClockReads(fn: ts.Node, sf: ts.SourceFile): number[] {
  const at: number[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && READERS.test(n.expression.text) && n.arguments.length < 2) at.push(n.getStart(sf))
    else if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) && ROUTE.test(n.getText(sf))) at.push(n.getStart(sf))
    ts.forEachChild(n, visit)
  }
  visit(fn)
  return at
}

function findings(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8')
  // Only a file that holds something is parsed: the rest of the tree costs a read, not a parse.
  if (!/\bhold(QuietNote|RidingNotice|BelowNotice|FoldedNotice|Notice)\(/.test(text)) return []
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const dated = datedNames(sf)
  const out: string[] = []
  let filePinned = false
  const scanFile = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && /^(beforeEach|beforeAll)$/.test(n.expression.getText(sf)) && PIN.test(n.getText(sf))) filePinned = true
    ts.forEachChild(n, scanFile)
  }
  scanFile(sf)
  if (filePinned) return out
  const tests = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && /^(it|test)(\.(?!each)\w+)?$/.test(n.expression.getText(sf))) {
      const fn = n.arguments.find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a))
      if (fn) {
        const body = fn.getText(sf)
        const reads = realClockReads(fn, sf)
        if (reads.length && !PIN.test(body)) {
          const visit = (c: ts.Node): void => {
            if (ts.isCallExpression(c) && ts.isIdentifier(c.expression) && HOLD.test(c.expression.text)
              && reads.some((r) => r > c.getStart(sf)) && c.arguments.slice(1).some((a) => isDated(a, sf, dated))) {
              const { line } = sf.getLineAndCharacterOfPosition(c.getStart(sf))
              out.push(`${path.relative(ROOT, file)}:${line + 1}`)
            }
            ts.forEachChild(c, visit)
          }
          visit(fn)
        }
        return
      }
    }
    ts.forEachChild(n, tests)
  }
  tests(sf)
  return out
}

describe('a test that holds notes at a written date reads them on a pinned clock', () => {
  it('reads the test files', () => {
    expect(files(path.join(ROOT, 'tests')).length).toBeGreaterThan(1000)
  })

  it('no test reads the held list of notes held at a written date on the real clock', () => {
    expect(files(path.join(ROOT, 'tests')).flatMap(findings)).toEqual([])
  })

  it('catches the shape that failed in the deep test', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-fixed-date-guard-'))
    try {
      const file = path.join(dir, 'x.test.ts')
      fs.writeFileSync(file, [
        "const T0 = Date.parse('2026-12-10T04:22:00Z')",
        "it('a', async () => {",
        "  await holdQuietNote(SID, key, { at: T0 + 60_000, text: 'x' })",
        "  await request(app()).get(`/api/sessions/${SID}/held-notes`)",
        '})',
        "it('b', async () => {",
        "  vi.useFakeTimers({ toFake: ['Date'], now: T0 })",
        "  await holdQuietNote(SID, key, { at: T0, text: 'x' })",
        '  listHeldNotes(SID)',
        '})',
        "it('c', async () => {",
        "  await holdQuietNote(SID, key, { at: Date.now(), text: 'x' })",
        '  listHeldNotes(SID)',
        '})',
        "it('d', async () => {",
        "  await holdNotice(SID, 'k', 'text', { now: Date.parse('2026-01-01T00:00:00Z') })",
        "  expect(held.get(SID)).toBeDefined()",
        '})',
        "it('e', async () => {",
        "  await holdNotice(SID, 'k', 'text', { now: T0 })",
        '  listHeldNotes(SID, T0)',
        '})',
        "it('g', async () => {",
        '  pendingHeldNotices(SID)',
        "  await holdNotice(SID, 'k', 'text', { now: T0 })",
        '})',
        "it('f', async () => {",
        "  await holdNotice(SID, 'k', 'text', { now: new Date('2026-01-01T00:00:00Z').getTime() })",
        '  pendingHeldNotices(SID)',
        '})',
      ].join('\n'))
      expect(findings(file).map((f) => f.split(':').at(-1))).toEqual(['3', '28'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
