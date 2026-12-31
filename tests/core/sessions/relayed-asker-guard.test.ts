/**
 * Nothing that asks the leader through the bridge may lose who asked (src/core/sessions/relayed-asker.ts).
 * 2026-12-31: the companion judged a check's send right and the relay carried nothing of it, so the
 * leader stored it as the user's own words; its stop and its launch had the same hole.
 *
 * Read from the source, so a new relay, or a new relayed action that asks "was it he", fails here until
 * it carries the answer.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../..')
/** The three commands a daemon passes up to the leader's own server. */
const RELAYS = ['session.message', 'session.launch', 'session.control']
/** A relay that is no request's: Walnut's own copy of a recording, made by a timer. */
const NO_REQUEST = new Set(['src/core/stt/voice-archive-replication.ts'])
/** How a frame or a call names the stand-in behind it. */
const CARRIES = /\.\.\.(?:asked|asker\.wire|standIn(?:Wire\(\)|OfWire\()|\(o\.standIn \?)/
/** The routes' ways to a session.control. */
const CONTROL_CALLS = new Set(['relayControlAction', 'driveControlRelay', 'callPrimaryControl'])

const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
})
const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true)
function calls(sf: ts.SourceFile, want: (name: string) => boolean): ts.CallExpression[] {
  const out: ts.CallExpression[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const name = ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : ''
      if (want(name)) out.push(n)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}
const literal = (n: ts.Node | undefined): string | undefined => (n && ts.isStringLiteralLike(n) ? n.text : undefined)
/** The body of the function a call stands in, up to the file: what the call can name. */
function around(n: ts.Node): string {
  let at: ts.Node = n
  let outer = n.getText()
  while (at.parent) { at = at.parent; if (ts.isFunctionLike(at)) outer = at.getText() }
  return outer
}

const sources = files(path.join(ROOT, 'src')).filter((f) => /bridgeRequest|relayControlAction|driveControlRelay|callPrimaryControl/.test(fs.readFileSync(f, 'utf8')))
  .map((f) => ({ rel: path.relative(ROOT, f), sf: parse(f) }))

describe('a relay to the leader carries who asked', () => {
  it('every relayed frame names the stand-in behind it', () => {
    const relays = sources.flatMap(({ rel, sf }) => calls(sf, (n) => n === 'bridgeRequest')
      .filter((c) => c.arguments.some((a) => RELAYS.includes(literal(a) ?? '')))
      .map((c) => ({ rel, text: rel.endsWith('session-launch-v1.ts') ? sf.getText() : around(c) })))
    expect(relays.length).toBeGreaterThanOrEqual(5)
    const silent = relays.filter((r) => !NO_REQUEST.has(r.rel) && !CARRIES.test(r.text)).map((r) => r.rel)
    expect(silent, 'spread the stand-in the route read first (relayAskerOf), standInWire() (a request\'s) or standInOfWire(row) (a banked one\'s) into the frame').toEqual([])
  })

  it('every relayed message and launch carries the verdict, over any the request\'s body names', () => {
    const relays = sources.flatMap(({ rel, sf }) => calls(sf, (n) => n === 'bridgeRequest')
      .filter((c) => c.arguments.some((a) => ['session.message', 'session.launch'].includes(literal(a) ?? '')) && !NO_REQUEST.has(rel))
      .map((c) => ({ rel, text: rel.endsWith('session-launch-v1.ts') ? sf.getText() : around(c) })))
    expect(relays.length).toBeGreaterThanOrEqual(3)
    expect(relays.filter((r) => !/\bperson\b/.test(r.text)).map((r) => r.rel), 'send person: true or false, never only true').toEqual([])
    const launch = sources.find((s) => s.rel.endsWith('session-launch-v1.ts'))!.sf.getText()
    expect(launch).toMatch(/\.\.\.req\.body, message, person: asker\.person, standIn: undefined, \.\.\.asker\.wire/)
    // A mark passed on only when true reads, further on, as none came: the leader would guess again.
    const passed = ['src/core/send-queue.ts', 'src/core/send-queue-sweep.ts', 'src/providers/daemon-bridge-relays.ts', 'src/web/routes/cloud-session-send.ts']
      .filter((f) => /\{ person: true/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(passed).toEqual([])
  })

  it('a route reads who asks before it waits for anything: a stand-in\'s mark ends with its connection', () => {
    for (const [file, read] of [['session-send-v1', 'relayAskerOf(req'], ['session-launch-v1', 'relayAskerOf(req'], ['session-lifecycle-v1', 'const stopper = routeStopper(req)']] as const) {
      const text = fs.readFileSync(path.join(ROOT, `src/web/routes/${file}.ts`), 'utf8')
      const at = text.indexOf(read)
      expect(at, file).toBeGreaterThan(0)
      expect(text.slice(text.lastIndexOf('Router.post(', at), at), file).not.toContain('await ')
    }
  })

  it('a stand-in\'s Stop is its own on the leader: named his, its next message would not end it', () => {
    expect(fs.readFileSync(path.join(ROOT, 'src/core/sessions/session-controls.ts'), 'utf8')).toMatch(/interruptSession\(sessionId, 'mobile-control-bridge',[^;]*ambientStandIn\(\) \? 'stand-in'/)
  })

  it('a queue on another host is told whose words it takes', () => {
    const untold = files(path.join(ROOT, 'src')).filter((f) => fs.readFileSync(f, 'utf8').includes('sendViaHost('))
      .map((f) => ({ rel: path.relative(ROOT, f), sf: parse(f) }))
      .flatMap(({ rel, sf }) => calls(sf, (n) => n === 'sendViaHost')
        .filter((c) => !/\bcard\b/.test(c.getText()) || !CARRIES.test(c.getText())).map(() => rel))
    expect(untold).toEqual([])
  })

  it('the leader does each of them as that stand-in', () => {
    const conn = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-connection.ts'), 'utf8')
    expect(conn).toMatch(/asRelayedStandIn\(framed, \(\) => ledger\.withMobileMessageLock/)
    for (const [file, name] of [['mobile-launch', 'handleLaunchRelayRequest'], ['session-controls', 'handleSessionControlRelay']]) {
      const sf = parse(path.join(ROOT, `src/core/sessions/${file}.ts`))
      const fn = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name)
      expect(fn?.getText(), name).toContain('asRelayedStandIn(')
    }
  })

  it('every relayed action that asks "was it he" is told', () => {
    const sf = parse(path.join(ROOT, 'src/core/sessions/session-controls.ts'))
    const asks = new Set<string>()
    const visit = (n: ts.Node): void => {
      if (ts.isCaseClause(n) && /\bp\.person\b/.test(n.getText())) asks.add(literal(n.expression) ?? n.expression.getText())
      ts.forEachChild(n, visit)
    }
    visit(sf)
    expect([...asks]).toEqual(expect.arrayContaining(['terminate', 'retry', 'interrupt', 'permission']))
    const untold = sources.flatMap(({ rel, sf: s }) => calls(s, (n) => CONTROL_CALLS.has(n))
      .filter((c) => c.arguments.some((a) => asks.has(literal(a) ?? '')) && !c.arguments.some((a) => ts.isObjectLiteralExpression(a) && /\bperson\b/.test(a.getText())))
      .map((c) => `${rel}: ${c.getText().slice(0, 80)}`))
    expect(untold, 'pass person: whether the request is the user\'s (send-sent-by.ts routeIsPerson, routeStopper)').toEqual([])
  })
})
