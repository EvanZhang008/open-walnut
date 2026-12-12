/**
 * Guard: what is sent on the bus during the boot reaches a subscriber that startServer only starts
 * after it listens (event-bus.ts beginBootWindow), so a session started the moment a restarted
 * server answers is not lost (2026-12-12: 6 of 6 such sessions died; tests/e2e/session-at-boot-e2e.test.ts
 * runs one).
 *
 * The class: every bus subscriber startServer starts after the listen. The window covers one only when
 * it subscribes with `bootReplay: true` (opt-in: a subscriber a request opens gets live events only)
 * before bus.endBootWindow() in the boot's own awaited sequence. This fails when:
 *   - the window no longer opens before the listen, or no longer closes at the boot's end or on a throw;
 *   - a bus.subscribe after the listen has no bootReplay (unless it is listed live-only below, with why),
 *     sits after endBootWindow, or inside a callback the boot does not wait for (a `void (async () => ...)()`,
 *     a `.then(...)`, a timer), where it may come after the close;
 *   - the session or subagent runner, or the triage subscribers the boot starts, lose the flag or are
 *     started after the close;
 *   - a stop leaves the window open for the next boot.
 * What this reading cannot see (a module the boot starts that subscribes later) the bus says at run time,
 * 'a boot subscriber came after the boot window closed', which tests/e2e/session-at-boot-e2e.test.ts refuses.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const REPO = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8')

const file = ts.createSourceFile('server.ts', read('src/web/server.ts'), ts.ScriptTarget.Latest, true)

function topFunction(name: string): ts.FunctionDeclaration {
  const fn = file.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name)
  expect(fn, name).toBeTruthy()
  return fn!
}

function calls(root: ts.Node, text: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = []
  const walk = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText(file) === text) out.push(n)
    ts.forEachChild(n, walk)
  }
  walk(root)
  return out
}

/** The functions between a call and `root`, each with whether the boot waits for it. */
function enclosing(call: ts.Node, root: ts.Node): Array<{ line: number; waited: boolean }> {
  const out: Array<{ line: number; waited: boolean }> = []
  for (let n = call.parent; n && n !== root; n = n.parent) {
    if (!ts.isArrowFunction(n) && !ts.isFunctionExpression(n)) continue
    // Waited: an IIFE the boot awaits, `await (async () => { ... })()`.
    let up: ts.Node = n.parent
    while (ts.isParenthesizedExpression(up)) up = up.parent
    const waited = ts.isCallExpression(up) && up.expression !== n && ts.isAwaitExpression(up.parent)
      && ts.isParenthesizedExpression(up.expression) && up.expression.expression === n
    out.push({ line: file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1, waited })
  }
  return out
}

/** After-listen subscribers with live events only, and why. */
const LIVE_ONLY: Record<string, string> = {
  'web-ui': 'a client reads its own snapshot when it connects; a replay would show it twice',
}

const hasBootReplay = (c: ts.CallExpression) => {
  const o = c.arguments[2]
  return !!o && ts.isObjectLiteralExpression(o) && o.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText(file) === 'bootReplay' && p.initializer.kind === ts.SyntaxKind.TrueKeyword)
}
/** The one bus.subscribe in `rel` whose first argument reads `first`, and whether it asks for bootReplay. */
function subscribeIn(rel: string, first: string): boolean {
  const sf = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true)
  const found: ts.CallExpression[] = []
  const walk = (n: ts.Node) => { if (ts.isCallExpression(n) && n.expression.getText(sf) === 'bus.subscribe' && n.arguments[0]?.getText(sf) === first) found.push(n); ts.forEachChild(n, walk) }
  walk(sf)
  expect(found.length, `${rel}: bus.subscribe(${first}, ...)`).toBe(1)
  const o = found[0]!.arguments[2]
  return !!o && ts.isObjectLiteralExpression(o) && o.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === 'bootReplay' && p.initializer.kind === ts.SyntaxKind.TrueKeyword)
}
const inCatch = (n: ts.Node) => { for (let p = n.parent; p; p = p.parent) if (ts.isCatchClause(p)) return true; return false }

const lineOf = (n: ts.Node) => file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1
const nameOf = (c: ts.CallExpression) => { const a = c.arguments[0]; return a && ts.isStringLiteral(a) ? a.text : a?.getText(file) ?? '?' }

describe('the bus keeps the boot\'s events for every subscriber startServer starts after it listens', () => {
  const start = topFunction('startServer')
  const one = (text: string) => { const found = calls(start, text); expect(found.length, text).toBe(1); return found[0]! }
  const begin = one('bus.beginBootWindow')
  const ends = calls(start, 'bus.endBootWindow')
  const end = ends.find((c) => !inCatch(c))!
  const listen = one('handover.listenThroughFront')

  it('opens the window before the listen and closes it at the boot\'s end, both in the boot\'s own sequence', () => {
    expect(begin.pos).toBeLessThan(listen.pos)
    expect(end.pos).toBeGreaterThan(listen.pos)
    expect(enclosing(begin, start.body!)).toEqual([])
    expect(end, 'the close at the boot\'s end').toBeTruthy()
    // The close waits for the boot subscribers the boot started but does not wait for (bootSubscribersPending),
    // not holding the boot's answer, and only for its own window: a stopped boot's close never closes the next one.
    const closeStmt = start.body!.statements.flatMap((s) => ts.isTryStatement(s) ? [...s.tryBlock.statements] : [s]).find((s) => s.pos <= end.pos && end.end <= s.end)!
    expect(closeStmt.getText(file)).toMatch(/^void Promise\.all\(bootSubscribersPending\)\.then\(\(\) => \{ if \(bootWindowOf === bootWindowGeneration\) bus\.endBootWindow\(\) \}\)$/)
    expect(start.body!.getText(file)).toMatch(/bus\.beginBootWindow\(\)\n\s*bootSubscribersPending = \[\]\n\s*const bootWindowOf = \+\+bootWindowGeneration\n/)
    expect(start.body!.getText(file).indexOf('bus.endBootWindow()')).toBeGreaterThan(start.body!.getText(file).indexOf("startupPhase('ALL DONE"))
    // A throw after the open closes it: the rest of the boot is one try whose catch closes the window.
    const tries = start.body!.statements.filter(ts.isTryStatement)
    expect(tries.length).toBe(1)
    expect(tries[0]!.pos).toBeGreaterThanOrEqual(begin.end)
    expect(tries[0]!.tryBlock.getText(file)).toContain('handover.listenThroughFront(')
    expect(tries[0]!.catchClause?.block.getText(file) ?? '').toContain('bus.endBootWindow()')
    expect(ends.filter(inCatch).length).toBe(1)
    // The boot's early returns (a handed-over server, a standby, a promotion wait) come before the
    // window opens, so none leaves it open; a return between the two would.
    const returns: ts.ReturnStatement[] = []
    const walk = (n: ts.Node) => { if (ts.isFunctionLike(n)) return; if (ts.isReturnStatement(n)) returns.push(n); ts.forEachChild(n, walk) }
    ts.forEachChild(start.body!, walk)
    expect(returns.length).toBeGreaterThan(1)
    expect(returns.filter((r) => r.pos > begin.pos && r.pos < end.pos).map(lineOf)).toEqual([])
  })

  it('every bus.subscribe after the listen comes before the close and inside the boot\'s awaited sequence', () => {
    const after = calls(start, 'bus.subscribe').filter((c) => c.pos > listen.pos)
    // Today's set; a new one joins the scan by itself.
    expect(after.length).toBeGreaterThanOrEqual(10)
    const bad = after.flatMap((c) => {
      const why: string[] = []
      if (c.pos > end.pos) why.push('after bus.endBootWindow()')
      const live = LIVE_ONLY[nameOf(c)]
      if (!live && !hasBootReplay(c)) why.push('no bootReplay: true (or a LIVE_ONLY entry with why)')
      if (live && hasBootReplay(c)) why.push('listed LIVE_ONLY but asks for bootReplay')
      const fns = enclosing(c, start.body!).filter((f) => !f.waited)
      if (fns.length) why.push(`inside a callback the boot does not wait for (line ${fns.map((f) => f.line).join(', ')})`)
      return why.length ? [`${nameOf(c)} (src/web/server.ts:${lineOf(c)}): ${why.join('; ')}`] : []
    })
    expect(bad).toEqual([])
  })

  it('the session and subagent runners start inside the window and subscribe under their names when they start', () => {
    for (const [init, rel, name] of [
      ['sessionRunner.init', 'src/providers/claude-code-session.ts', 'session-runner'],
      ['subagentRunner.init', 'src/providers/subagent-runner.ts', 'subagent-runner'],
    ] as const) {
      const c = one(init)
      expect(c.pos, init).toBeGreaterThan(listen.pos)
      expect(c.pos, init).toBeLessThan(end.pos)
      expect(enclosing(c, start.body!).filter((f) => !f.waited), init).toEqual([])
      expect(subscribeIn(rel, `'${name}'`), `${rel}: the ${name} subscribe asks for bootReplay`).toBe(true)
    }
  })

  it('the triage subscribers the boot starts ask for bootReplay, and the window waits for them before it closes', () => {
    for (const [rel, name] of [
      ['src/core/triage/bootstrap.ts', 'TRIAGE_CONFIG_SUBSCRIBER'],
      ['src/core/triage/collect.ts', 'TRIAGE_COLLECT_SUBSCRIBER'],
      ['src/core/triage/runs.ts', 'TRIAGE_RUNS_SUBSCRIBER'],
    ] as const) {
      expect(subscribeIn(rel, name), `${rel}: ${name} asks for bootReplay`).toBe(true)
    }
    // Each of the three is in bootSubscribersPending, pushed in the boot's own sequence before the close.
    const pushed = calls(start, 'bootSubscribersPending.push')
    for (const mod of ['triage/bootstrap.js', 'triage/collect.js', 'triage/runs.js']) {
      const c = pushed.find((p) => p.arguments[0]?.getText(file).includes(`import('../core/${mod}')`))
      expect(c, `bootSubscribersPending.push(import('../core/${mod}')...)`).toBeTruthy()
      expect(c!.pos).toBeLessThan(end.pos)
      expect(enclosing(c!, start.body!).filter((f) => !f.waited), mod).toEqual([])
    }
  })

  it('a stop closes the window, so nothing a stopped boot kept reaches the next boot\'s subscribers', () => {
    const stop = topFunction('stopServer')
    expect(calls(stop, 'bus.endBootWindow').length).toBe(1)
    expect(stop.body!.getText(file)).toMatch(/bootWindowGeneration\+\+\n\s*bus\.endBootWindow\(\)/)
  })
})
