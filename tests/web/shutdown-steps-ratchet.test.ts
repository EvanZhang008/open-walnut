/**
 * Every wait in stopServer() is bounded: it runs through shutdownStep
 * (src/web/shutdown-steps.ts), or it is one of the waits listed here with why.
 *
 * The class: a teardown step that waits on outside work with no end of its own
 * holds the whole shutdown into the 7 s bail, and every step after it is never
 * run. Members found so far: the HTTP close waiting on long polls (2026-11-10),
 * the external session importer's stop waiting on an import pass (2026-11-12),
 * the HTTP close's fixed drain grace running past what the bail had left
 * (2026-12-06: no step named in the bail's line). A new `await` added to
 * stopServer fails here until it is a shutdownStep, and a wait with a grace of
 * its own takes it from shutdownGraceMs, so it ends before the bail.
 *
 * And no stop work goes around the steps unawaited: a `void <promise>` or a bare
 * `import(...).then(...)` in stopServer was invisible to a handover's "no released
 * while the stop still runs" check (the instance lock's release, the last minute's
 * usage counts). Such work is a step, or shutdownWork, which that check counts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const root = path.join(import.meta.dirname, '..', '..')

/** Waits that need no step, each with why. Matched against the text after `await `. */
const ALLOWED: Array<{ re: RegExp; why: string }> = [
  { re: /^shutdownStep\(/, why: 'the bounded step itself' },
  { re: /^\(?import\(/, why: 'a module import: the server already loaded it, so it resolves at once' },
  { re: /^Promise\.all\(\[\s*import\([^)]*\),\s*import\([^)]*\),?\s*\]\)/, why: 'module imports only' },
  { re: /^settleWritersForSwitch\(/, why: 'a leader switch\'s stop only: each writer is waited for through withDeadline (its budget, at most a tenth of the commit window, plus 10 s), inside the bail that walnut web widens by the commit window for this stop' },
  { re: /^finalStop\.run\(/, why: 'a leader switch\'s final batch (final-stop.ts), last: bounded by its commit window, which walnut web adds to its bail for this stop only, and a signal aborts it (commands/web.ts)' },
]

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
}

/** The body of `export async function <name>(` up to its matching brace. */
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`)
  expect(start, `${name} not found`).toBeGreaterThanOrEqual(0)
  const open = src.indexOf('{', src.indexOf(')', start))
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i)
  }
  throw new Error(`${name}: no closing brace`)
}

/** Remove the argument list of every `shutdownStep(` (or `call(`) call: waits inside a step are its own. */
function withoutStepBodies(body: string, call = 'shutdownStep'): string {
  let out = ''
  let i = 0
  for (;;) {
    const at = body.indexOf(`${call}(`, i)
    if (at < 0) return out + body.slice(i)
    const open = at + call.length
    out += body.slice(i, open + 1)
    let depth = 0
    let j = open
    for (; j < body.length; j++) {
      if (body[j] === '(') depth++
      else if (body[j] === ')' && --depth === 0) break
    }
    out += ')'
    i = j + 1
  }
}

/** Stop work started and not awaited outside shutdownStep and shutdownWork: `void x` and a statement that is a bare import(). */
function unawaitedWork(src: string): string[] {
  const body = withoutStepBodies(withoutStepBodies(functionBody(stripComments(src), 'stopServer')), 'shutdownWork')
  const bad: string[] = []
  for (const m of body.matchAll(/(?:^|[;{}\n])\s*(void\s+[^\n]*|import\([^\n]*)/g)) {
    // A line that goes on an expression (an item of `Promise.all([`, an argument) starts no statement.
    const before = body.slice(0, m.index! + 1).trimEnd()
    if (/[,([=&|?:+]$/.test(before)) continue
    bad.push(m[1]!.trim())
  }
  return bad
}

function unboundedWaits(src: string): string[] {
  // Waits inside shutdownWork are the work's own: the stop never waits for them.
  const body = withoutStepBodies(withoutStepBodies(functionBody(stripComments(src), 'stopServer')), 'shutdownWork')
  const bad: string[] = []
  for (const m of body.matchAll(/\bawait\s+/g)) {
    const rest = body.slice(m.index! + m[0].length)
    if (ALLOWED.some((a) => a.re.test(rest))) continue
    bad.push(rest.split('\n')[0]!.trim())
  }
  return bad
}

describe('stopServer waits only through bounded steps', () => {
  const src = fs.readFileSync(path.join(root, 'src/web/server.ts'), 'utf-8')

  it('has no await outside shutdownStep but the listed ones', () => {
    expect(unboundedWaits(src)).toEqual([])
  })

  it('starts no stop work unawaited outside shutdownStep and shutdownWork', () => {
    expect(unawaitedWork(src)).toEqual([])
  })

  it('names every step and every piece of stop work once (a handover\'s released waits for each by name)', () => {
    const body = functionBody(stripComments(src), 'stopServer')
    for (const call of ['shutdownStep', 'shutdownWork']) {
      const names = [...body.matchAll(new RegExp(`\\b${call}\\(\\s*'([^']+)'`, 'g'))].map((m) => m[1]!)
      expect(names.length, call).toBeGreaterThan(5)
      expect(names.filter((n, i) => names.indexOf(n) !== i), `${call} names used twice`).toEqual([])
    }
  })

  it('the scan finds unawaited stop work (the instance lock\'s release and a module stop, as they were)', () => {
    const before = `export async function stopServer(opts = {}) {
  beginShutdownSteps()
  shutdownWork('fine', async () => (await import('./a.js')).stopA())
  void import('../core/usage-watch/runtime.js').then((m) => m.stopRealUse()).catch(() => {})
  import('../core/instance-lock.js')
    .then(({ releaseInstanceLock }) => releaseInstanceLock())
    .catch(() => {})
  const kept = import('./b.js').then((m) => m.stopB())
  const [c, d] = await Promise.all([import('./c.js'),
    import('./d.js')])
  await shutdownStep('b', () => kept)
}`
    const bad = unawaitedWork(before)
    expect(bad).toHaveLength(2)
    expect(bad[0]).toMatch(/^void import\('..\/core\/usage-watch/)
    expect(bad[1]).toMatch(/^import\('..\/core\/instance-lock/)
  })

  it('closes the HTTP server only in a step, its drain cut to what the bail leaves', () => {
    const body = functionBody(stripComments(src), 'stopServer')
    const calls = [...body.matchAll(/closeHttpServer\(/g)]
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) {
      const args = body.slice(c.index!, c.index! + 200)
      expect(args).toMatch(/graceMs\b/)
    }
    expect(body).toMatch(/const graceMs = shutdownGraceMs\(HTTP_DRAIN_GRACE_MS\)/)
    // The step's budget follows the cut drain, never a fixed one (a hung close would crowd out the steps after it).
    expect(body).toMatch(/shutdownStep\('http close',[\s\S]*?budgetMs:\s*graceMs\s*\+/)
    expect(withoutStepBodies(body)).not.toMatch(/closeHttpServer\(/)
  })

  it('starts the shared budget before its first wait', () => {
    const body = functionBody(stripComments(src), 'stopServer')
    expect(body.indexOf('beginShutdownSteps(')).toBeGreaterThanOrEqual(0)
    expect(body.indexOf('beginShutdownSteps(')).toBeLessThan(body.search(/\bawait\s/))
  })

  // A leader switch's stop: walnut web widens its bail by the commit window, and the final batch runs past the
  // usual bail. The 2026-12-07 member: the steps' clock was never told, so the step after the batch (the permit's
  // release) had a budget of 0 ms. The clock learns of the same stretch where the batch begins.
  it('a switch stop tells the steps of its widened bail before the final batch, by the amount walnut web adds', () => {
    const body = functionBody(stripComments(src), 'stopServer')
    const widened = body.indexOf('extendShutdownBail(finalStop.windowMs)')
    const batch = body.indexOf('finalStop.run(')
    expect(widened, 'stopServer must call extendShutdownBail(finalStop.windowMs)').toBeGreaterThanOrEqual(0)
    expect(batch).toBeGreaterThanOrEqual(0)
    expect(widened).toBeLessThan(batch)
    // Not before the HTTP close and the last writes: they stay inside the usual bail, and the window stays the batch's.
    expect(widened).toBeGreaterThan(body.indexOf("shutdownStep('session audit lines'"))
    expect(body.match(/extendShutdownBail\(/g)).toHaveLength(1)
    // At least one step runs after the batch (the permit's release): the reason the clock must know.
    expect(body.slice(batch)).toMatch(/shutdownStep\('leader permit release'/)
    // The other half: what walnut web arms for this stop, and what it tells stopServer. Matched as text on purpose:
    // a change of either line fails here until the amount stopServer adds is checked against it.
    const web = stripComments(fs.readFileSync(path.join(root, 'src/commands/web.ts'), 'utf-8'))
    expect(web).toMatch(/armBail\(SHUTDOWN_BAIL_MS \+ \(forSwitch \? forSwitch\.windowMs : 0\)\)/)
    expect(web).toMatch(/stopServer\(\{ reason: forSwitch \? SWITCH_STOP_REASON[^}]*bailMs: SHUTDOWN_BAIL_MS[^}]*\}\)/)
  })

  // The audit lines of the renames and deletes (core/session-audit.ts) are on disk before a switch's final batch takes
  // the file, after the requests the HTTP close drained asked for theirs, inside the usual bail. Its behaviour test is
  // slow (tests/web/session-audit-stop.test.ts), so the place is pinned here, where every land runs it.
  it('waits for the session audit lines after the HTTP close and the last writes, before the switch\'s final batch', () => {
    const body = functionBody(stripComments(src), 'stopServer')
    const step = body.indexOf("shutdownStep('session audit lines'")
    expect(step, "stopServer must have the step 'session audit lines'").toBeGreaterThanOrEqual(0)
    expect(body.slice(step, body.indexOf('\n', step))).toMatch(/sessionAuditsSettled\(\)[\s\S]*afterClose: true/)
    expect(step).toBeGreaterThan(body.indexOf("shutdownStep('http close'"))
    expect(step).toBeGreaterThan(body.indexOf("shutdownStep('held notices, last'"))
    expect(step).toBeLessThan(body.indexOf('extendShutdownBail(finalStop.windowMs)'))
    expect(step).toBeLessThan(body.indexOf('finalStop.run('))
    // Not in the finally block, where a thrown step above would leave it after the batch or skip it.
    expect(step).toBeLessThan(body.lastIndexOf('} finally {'))
    expect(body.lastIndexOf('} finally {')).toBeGreaterThan(body.indexOf('finalStop.run('))
  })

  it('the scan finds a new unbounded wait (the 2026-11-12 importer stop, as it was)', () => {
    const before = `export async function stopServer(opts = {}) {
  beginShutdownSteps()
  await shutdownStep('fine', async () => { await slow() })
  if (externalSessionImporter) {
    try { await externalSessionImporter.stop() } catch { /* already logged */ }
  }
  const { x } = await import('./x.js')
  try { await closeHttpServer(httpServer, {}) } finally { httpServer = null }
}`
    const bad = unboundedWaits(before)
    expect(bad).toHaveLength(2)
    expect(bad[0]).toMatch(/^externalSessionImporter\.stop\(\)/)
    // The 2026-12-06 member: the HTTP close awaited outside a step, on its fixed grace.
    expect(bad[1]).toMatch(/^closeHttpServer\(/)
  })
})
