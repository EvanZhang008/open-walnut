/**
 * Every way a leader's link leaves the daemon is judged for the restart hold
 * (src/providers/leader-restart-hold.ts linkDropHoldMs).
 *
 * The class: a leader's server goes away for a few seconds (a deploy, an update, a crash) and a
 * session's call that needs it, made in that gap, is answered `needs_leader` "This needs your Mac",
 * marked final. Members so far: 2026-11-30, no signal at all (14 calls in 48 h; the stop notice);
 * 2026-12-02, the daemon's own restart (the leader links file); 2026-12-06, the notice lost with the
 * tunnel it travelled on (a deploy ends the tunnels in the instant it signals the server: one host got
 * no notice for 21 hours of deploys, three calls failed). The hold no longer depends on the notice
 * arriving: a link that closes while its leader took calls arms a short grace by itself.
 *
 * This guard fails when a link can leave the daemon's set without that judgement, when the judgement
 * reads the link after it left the set (it then names no Walnut and the grace is never armed), or when
 * a new place arms or ends a mark without being listed here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const root = path.join(import.meta.dirname, '..', '..')
const src = fs.readFileSync(path.join(root, 'src/providers/daemon-standalone.ts'), 'utf-8')

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
}

/** The body of `function <name>(` up to its matching brace. */
function functionBody(text: string, name: string): string {
  const start = text.indexOf(`function ${name}(`)
  expect(start, `${name} not found`).toBeGreaterThanOrEqual(0)
  // The parameter list may hold arrow types and object types: its own closing parenthesis, then the body's brace.
  let i = text.indexOf('(', start)
  for (let parens = 0; i < text.length; i++) {
    if (text[i] === '(') parens++
    else if (text[i] === ')' && --parens === 0) break
  }
  const arrow = text.indexOf('=>', i)
  // A return type written as an arrow type or an object type: the body is the brace after it.
  const next = text.indexOf('{', i)
  const open = arrow > i && arrow < next && /^\)\s*:\s*\([^)]*\)\s*=>/.test(text.slice(i, arrow + 2)) ? text.indexOf('{', arrow) : next
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i)
  }
  throw new Error(`${name}: no closing brace`)
}

/** The name of the function each match of `re` sits in (the nearest `function x(` above it at column 0). */
function ownersOf(text: string, re: RegExp): string[] {
  const out: string[] = []
  for (const m of text.matchAll(re)) {
    const before = text.slice(0, m.index!)
    const fn = [...before.matchAll(/^(?:async )?function (\w+)\(/gm)].pop()
    out.push(fn ? fn[1]! : '(top level)')
  }
  return out.sort()
}

const code = stripComments(src)

describe('a leader\'s link never leaves the daemon unjudged', () => {
  it('a socket leaves the set in one place only: handleDisconnect', () => {
    expect(ownersOf(code, /\bwsClients\.delete\(/g)).toEqual(['handleDisconnect'])
  })

  it('handleDisconnect reads what the link was before it leaves the set, and judges the drop after', () => {
    const body = functionBody(code, 'handleDisconnect')
    const leaves = body.indexOf('wsClients.delete(ws)')
    const who = body.indexOf('const leaderOf =')
    const said = body.indexOf('const saidStops =')
    const calls = body.indexOf('const tookCalls =')
    const judged = body.indexOf('linkDropHoldMs(')
    const marked = body.indexOf('leaderStopMarks.note(')
    for (const [name, at] of Object.entries({ leaves, who, said, calls, judged, marked })) expect(at, name).toBeGreaterThanOrEqual(0)
    // Before: the link still names its Walnut, and the gateway's pick still counts it.
    expect(who).toBeLessThan(leaves)
    expect(said).toBeLessThan(leaves)
    expect(calls).toBeLessThan(leaves)
    // After: whether any leader of that Walnut still takes calls is asked without this link.
    expect(judged).toBeGreaterThan(leaves)
    expect(marked).toBeGreaterThan(judged)
    // Took calls: the gateway's own pick, so a silent leader (the Mac asleep, its socket open) arms nothing.
    expect(body.slice(calls, leaves)).toMatch(/leaderTakesNow\(leaderOf\)/)
    // A leader only: never the bridge, a follower, a lane or a probe.
    expect(body.slice(who, said)).toMatch(/isServerClient\(ws\)/)
    // The grace and the window are the daemon's own, never a literal here.
    expect(body.slice(judged, marked)).toMatch(/windowMs:\s*LEADER_RESTART_WINDOW_MS\b/)
    expect(body.slice(judged, marked)).toMatch(/graceMs:\s*LEADER_DROP_GRACE_WINDOW_MS\b/)
  })

  it('a stopping daemon hands on only the Walnuts held for the window, read in one place', () => {
    expect(ownersOf(code, /\bleaderStopMarks\.walnuts\(/g)).toEqual(['noteLeaderLinks'])
  })

  it('a mark is armed and ended only in the places listed here', () => {
    // The notice, the last daemon's leader links at a start, and a link's drop.
    expect(ownersOf(code, /\bleaderStopMarks\.note\(/g)).toEqual(['cmdLeaderStopping', 'handleDisconnect', 'takeLeaderLinks'])
    // Ended only once a leader of the Walnut really takes calls.
    expect(ownersOf(code, /\bleaderStopMarks\.clear\(/g)).toEqual(['settleLeaderStopMark'])
    expect(functionBody(code, 'settleLeaderStopMark')).toMatch(/leaderTakesNow\(home\)/)
  })

  it('a held call ends by its mark\'s own end, so a grace is never stretched to the window', () => {
    const body = functionBody(code, 'restartWatch')
    expect(body).toMatch(/restartHoldUntil\(/)
    expect(body).toMatch(/markUntil:\s*leaderStopMarks\.until\(home,\s*now\)/)
  })

  it('the scan finds a link dropped from the set elsewhere, and a judgement made after it left', () => {
    const elsewhere = `function handleDisconnect(ws) {\n  wsClients.delete(ws)\n}\nfunction dropQuiet(ws) {\n  wsClients.delete(ws)\n}\n`
    expect(ownersOf(elsewhere, /\bwsClients\.delete\(/g)).toEqual(['dropQuiet', 'handleDisconnect'])
    const late = functionBody(`function handleDisconnect(ws) {\n  wsClients.delete(ws)\n  const leaderOf = x(ws)\n}\n`, 'handleDisconnect')
    expect(late.indexOf('const leaderOf =')).toBeGreaterThan(late.indexOf('wsClients.delete(ws)'))
  })
})
