/**
 * The delivery ledger (src/core/sessions/delivery-ledger.ts) records each step of a message from bus
 * events, so a step taken before it subscribes is never written. 2026-12-11: a deploy's first
 * delivery-retry lap retired four parked rows at boot, before the ledger had started, and none of
 * them read `dropped` afterwards.
 *
 * The class: in startServer (src/web/server.ts), everything that can move a message comes after the
 * ledger's start, and that start is awaited, so its subscription exists before the next line runs.
 * "Can move a message" is read wide: any import of a module under src/core/sessions/ or
 * src/core/session-channel/ (whatever its form), any sessionRunner call, any wire*() call. One that
 * runs earlier and moves nothing is named in EARLY_OK with why; any other fails here.
 * And the ledger's own sender teller is installed before startDeliveryLedger returns.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const server = readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')

/** Modules startServer may import before the ledger, each moving no message. */
const EARLY_OK: Record<string, string> = {
  'sessions/ephemeral-guard': 'refuses an ephemeral server pointed at the real home; reads paths only',
  'session-channel/leader-permit': 'hands the leader permit reader to the channels; sends nothing',
}

const lineOf = (at: number) => server.slice(0, at).split('\n').length

describe('the delivery ledger starts before anything that moves a message', () => {
  const body = server.indexOf('export async function startServer(')
  const ledger = /await\s+import\('\.\.\/core\/sessions\/delivery-ledger\.js'\)\s*\.then\(\(m\) => \{?\s*m\.startDeliveryLedger\(\)/.exec(server)
  const ledgerAt = ledger?.index ?? -1

  it('is started once, inside startServer, awaited', () => {
    expect(body).toBeGreaterThan(0)
    expect(ledgerAt, 'no awaited start of the delivery ledger in server.ts').toBeGreaterThan(body)
    expect(server.split('startDeliveryLedger(').length - 1).toBe(1)
  })

  it('comes before every import from sessions/ or session-channel/, every sessionRunner call and every wire*() call', () => {
    expect(ledgerAt).toBeGreaterThan(body)
    const movers: Array<{ what: string; at: number }> = []
    for (const m of server.matchAll(/import\('\.\.\/core\/((?:sessions|session-channel)\/[\w/-]+)\.js'\)/g)) movers.push({ what: m[1], at: m.index! })
    for (const m of server.matchAll(/\bsessionRunner\.\w+\(|\bwire[A-Z]\w*\(/g)) movers.push({ what: m[0], at: m.index! })
    const inBoot = movers.filter((m) => m.at > body)
    // The ones that motivated this guard are still seen (the patterns did not go blind).
    for (const must of ['sessions/held-notices-sweep', 'sessions/delivery-retry', 'sessions/cold-hold', 'sessionRunner.init(', 'wireAgentWaitResend(']) {
      expect(inBoot.map((m) => m.what), `${must} is no longer matched`).toContain(must)
    }
    const early = inBoot.filter((m) => m.at < ledgerAt && !(m.what in EARLY_OK)).map((m) => `${m.what} (server.ts:${lineOf(m.at)})`)
    expect(early, `runs before the delivery ledger (server.ts:${lineOf(ledgerAt)}); move it below, or name it in EARLY_OK with why it moves no message`).toEqual([])
  })

  it('installs its sender teller before startDeliveryLedger returns (a static import, no await)', () => {
    const ledgerSrc = readFileSync(path.join(ROOT, 'src/core/sessions/delivery-ledger.ts'), 'utf8')
    expect(ledgerSrc).toMatch(/^import \{[^}]*\bobserveDeliveryStep\b[^}]*\} from '\.\/undelivered-tell\.js';$/m)
    const start = ledgerSrc.slice(ledgerSrc.indexOf('export function startDeliveryLedger('))
    expect(start.slice(0, start.indexOf('\n}\n'))).toMatch(/\n\s*stepObserver = observeDeliveryStep;/)
  })
})
