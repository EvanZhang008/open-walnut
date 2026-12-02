/**
 * Ratchet: the Mac is asked to give a phone message back (`askMacToWithdraw`, which fences its
 * id there for good) only by the direct gate, and only after the gate asked the host whether
 * it takes the session directly at all (`directPathShut`). 2026-12-02: a message given back for a
 * direct path that then refused it (a session another Walnut started, `not_owner`) went nowhere
 * and sat held for a day with the Mac's relay working (tests/web/routes/session-send-not-owner.test.ts).
 *
 * A new caller of askMacToWithdraw fails here until it asks directPathShut first.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const GATE = 'src/core/send-direct-gate.ts'

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) return walk(rel)
    return /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [rel] : []
  })
}

const code = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('the Mac fences a message only after the host was asked whether it takes it directly', () => {
  it('only the direct gate asks the Mac to give a message back', () => {
    const callers = walk('src').filter((f) => /\baskMacToWithdraw\(/.test(code(f)))
    expect(callers).toEqual([GATE])
    // Nor around it: the action itself is named only by the gate's ask and the Mac's own handler.
    const named = walk('src').filter((f) => /'message\.withdraw'/.test(code(f))).sort()
    expect(named).toEqual([GATE, 'src/core/sessions/session-controls.ts'])
    const text = code(GATE)
    const ask = text.slice(text.indexOf('export async function askMacToWithdraw('))
    expect(text.split("'message.withdraw'").length - 1, 'the gate names the action once').toBe(1)
    expect(ask.slice(0, ask.indexOf('\n}\n'))).toContain("'message.withdraw'")
  })

  it('the gate asks the host first', () => {
    const text = code(GATE)
    const gate = text.slice(text.indexOf('export async function directDeliveryGate('))
    const body = gate.slice(0, gate.indexOf('\n}\n'))
    const shut = body.search(/\bdirectPathShut\(/)
    const ask = body.search(/\baskMacToWithdraw\(/)
    expect(shut, 'directDeliveryGate asks directPathShut').toBeGreaterThan(-1)
    expect(ask, 'directDeliveryGate asks the Mac').toBeGreaterThan(-1)
    expect(shut, 'directPathShut comes before the Mac is asked').toBeLessThan(ask)
    // A shut path, or one the host did not answer for, returns before the Mac is asked.
    expect(body.slice(shut, ask)).toMatch(/'closed'/)
    expect(body.slice(shut, ask)).toMatch(/'host-silent'/)
  })
})
