/**
 * The arm of the Threads store's boot read (src/core/org/threads-boot-arm.ts), and where a server's
 * start sets it and takes it back (src/web/server.ts).
 *
 *  - The gate: with no hold an armed read starts at once; while the start's hold says the server
 *    before this one still runs it is held, asked again at each use, and once the hold said no it
 *    is never asked again; a hold that outlasts its bound gives the read up.
 *  - startServer, read as source (its syntax tree, so a line commented out is no call): it arms
 *    once, with a hold, in its own top-level flow after it took the instance lock and after its
 *    check for another holder of the database, behind no condition of its own; and every place
 *    that lets go of the instance lock takes the arm back first.
 *
 * The source check is the quick tier's tripwire. What the start really does is held on a real
 * startServer (tests/core/org/threads-boot-read-start.test.ts, the slow tier).
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { armThreadsBootRead, disarmThreadsBootRead, THREADS_BOOT_HOLD_MAX_MS, threadsBootReadArmed, threadsBootReadGate } from '../../../src/core/org/threads-boot-arm.js'

afterEach(() => { disarmThreadsBootRead() })

describe('the gate of the boot read', () => {
  it('nothing armed: off', () => {
    expect(threadsBootReadArmed()).toBe(false)
    expect(threadsBootReadGate()).toBe('off')
  })

  it('armed with no hold: the read starts, and the arm stays until the store takes it', () => {
    armThreadsBootRead()
    expect(threadsBootReadGate()).toBe('start')
    expect(threadsBootReadArmed()).toBe(true)
    disarmThreadsBootRead()
    expect(threadsBootReadGate()).toBe('off')
  })

  it('held while the hold says so, asked at each use, and never asked again once it said no', () => {
    let runs = true
    let asked = 0
    armThreadsBootRead({ holdWhile: () => { asked++; return runs } })
    expect(threadsBootReadGate()).toBe('held')
    expect(threadsBootReadGate()).toBe('held')
    expect(asked).toBe(2)
    expect(threadsBootReadArmed()).toBe(true)
    runs = false
    expect(threadsBootReadGate()).toBe('start')
    runs = true
    expect(threadsBootReadGate()).toBe('start')
    expect(asked).toBe(3)
  })

  it('a hold that outlasts its bound gives the read up: armed no more, whatever the hold says later', () => {
    let runs = true
    const armedAt = Date.now()
    armThreadsBootRead({ holdWhile: () => runs })
    expect(threadsBootReadGate(armedAt + THREADS_BOOT_HOLD_MAX_MS - 1_000)).toBe('held')
    expect(threadsBootReadGate(armedAt + THREADS_BOOT_HOLD_MAX_MS + 1_000)).toBe('given-up')
    expect(threadsBootReadArmed()).toBe(false)
    runs = false
    expect(threadsBootReadGate(armedAt + THREADS_BOOT_HOLD_MAX_MS + 2_000)).toBe('off')
  })

  it('a hold that ended inside its bound starts the read however late the next use comes', () => {
    let runs = true
    const armedAt = Date.now()
    armThreadsBootRead({ holdWhile: () => runs })
    runs = false
    expect(threadsBootReadGate(armedAt + 10 * THREADS_BOOT_HOLD_MAX_MS)).toBe('start')
  })

  it('a new arm starts a new hold, and a disarm drops both', () => {
    armThreadsBootRead({ holdWhile: () => true })
    expect(threadsBootReadGate()).toBe('held')
    armThreadsBootRead()
    expect(threadsBootReadGate()).toBe('start')
    armThreadsBootRead({ holdWhile: () => true })
    disarmThreadsBootRead()
    expect(threadsBootReadArmed()).toBe(false)
    expect(threadsBootReadGate()).toBe('off')
  })
})

const SERVER = path.resolve(import.meta.dirname, '../../../src/web/server.ts')

/** Every call in `root` whose callee is `name`, bare or as a property (`m.name()`), in source order. */
function callsOf(root: ts.Node, name: string): ts.CallExpression[] {
  const found: ts.CallExpression[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      if ((ts.isIdentifier(callee) && callee.text === name) || (ts.isPropertyAccessExpression(callee) && callee.name.text === name)) found.push(n)
    }
    ts.forEachChild(n, visit)
  }
  visit(root)
  return found.sort((a, b) => a.getStart() - b.getStart())
}

/** The kinds of node between `node` and `top` that are not plain blocks: a condition, a loop, a try, a function of its own. */
function wrappersBetween(node: ts.Node, top: ts.Node): string[] {
  const kinds: string[] = []
  for (let p = node.parent; p && p !== top; p = p.parent) {
    if (ts.isBlock(p) || ts.isExpressionStatement(p)) continue
    kinds.push(ts.SyntaxKind[p.kind]!)
  }
  return kinds
}

describe('startServer and the arm, read as source', () => {
  const text = fs.readFileSync(SERVER, 'utf8')
  const sf = ts.createSourceFile(SERVER, text, ts.ScriptTarget.ES2022, true)
  const start = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'startServer')

  it('arms once, with a hold, after the instance lock and the check for another holder of the database, behind no condition', () => {
    expect(start?.body, 'startServer is a function declared in src/web/server.ts').toBeDefined()
    const body = start!.body!
    expect(callsOf(sf, 'armThreadsBootRead').length, 'one arm in the whole file').toBe(1)
    const arms = callsOf(body, 'armThreadsBootRead')
    expect(arms.length).toBe(1)
    const arm = arms[0]!
    // In the start's own flow: inside blocks only, never an if, a loop, a try or a callback.
    expect(wrappersBetween(arm, body)).toEqual([])
    // With the hold: the read waits while the server a handover took over from still runs.
    const options = arm.arguments[0]
    expect(options && ts.isObjectLiteralExpression(options) && options.properties.some((p) => p.name?.getText() === 'holdWhile'), 'the arm is given holdWhile').toBe(true)
    const locks = callsOf(body, 'acquireInstanceLock')
    const holders = callsOf(body, 'assertNoForeignDbHolders')
    expect(locks.length).toBe(1)
    expect(holders.length).toBe(1)
    expect(arm.getStart()).toBeGreaterThan(locks[0]!.getEnd())
    expect(arm.getStart()).toBeGreaterThan(holders[0]!.getEnd())
  })

  it('every place that lets go of the instance lock takes the arm back first', () => {
    const releases = callsOf(sf, 'releaseInstanceLock')
    // The start's own (one function the start's paths and the signal path share) and the stop's.
    expect(releases.length).toBeGreaterThanOrEqual(2)
    for (const call of releases) {
      const line = sf.getLineAndCharacterOfPosition(call.getStart()).line + 1
      // The function the call is made in disarms, as a statement of its own, before the call (a
      // callback with no body of its own, `(m) => m.releaseInstanceLock()`, counts as its caller's).
      let disarmed = false
      for (let p: ts.Node | undefined = call.parent; p; p = p.parent) {
        if (!ts.isBlock(p)) continue
        disarmed = p.statements.some((s) => s.getEnd() <= call.getStart() && ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)
          && ts.isIdentifier(s.expression.expression) && s.expression.expression.text === 'disarmThreadsBootRead')
        if (disarmed || ts.isFunctionLike(p.parent)) break
      }
      expect(disarmed, `src/web/server.ts:${line} lets go of the instance lock without disarmThreadsBootRead() before it`).toBe(true)
    }
    // The function kept for the signal path and the stop is never the bare release.
    const kept: string[] = []
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === 'releaseInstanceLockSync') kept.push(n.right.getText())
      ts.forEachChild(n, visit)
    }
    visit(sf)
    expect(kept).toEqual(['letGoOfLock'])
  })
})
