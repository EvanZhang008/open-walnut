/**
 * A turn end's work never waits on a git fetch (2026-12-07, the Mac): main-ai's session:result
 * handler awaited gitPullWalnut before its phase, so a task stayed running up to 29 s after its
 * turn ended, and every turn end of a restart waited 11 s on one shared pull. The sync tick pulls
 * every cycle anyway. The class: any awaited data pull inside the main-ai bus handler.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const server = fs.readFileSync(path.join(__dirname, '../../src/web/server.ts'), 'utf8')

describe('the turn end pulls beside its work', () => {
  it('no await of a data pull inside the main-ai handler', () => {
    const start = server.indexOf("bus.subscribe('main-ai'")
    expect(start).toBeGreaterThan(0)
    const end = server.indexOf('bus.subscribe(', start + 1)
    const handler = server.slice(start, end > 0 ? end : undefined)
    expect(handler).not.toMatch(/await\s+(gitPullWalnut|gitSyncWalnut|autoSync)\s*\(/)
    // The pulls still happen, through the one helper.
    expect(handler.match(/pullAfterTurnEnd\('session (result|error)'\)/g)?.length).toBe(2)
  })
})
