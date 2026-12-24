/**
 * The words both notices use for a host whose link is up come from the one rule (hostConnectedWords in
 * src/core/hosts/host-problem.ts), so a link that keeps dropping never reads plain "Connected"
 * (2026-11-08: a laptop dropped every 30 s for hours and read "Connected" between drops). What the rule
 * says: host-flap.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

describe('a host that keeps dropping never reads plain "Connected"', () => {
  it('the shared words for a connected host come from the rule', () => {
    for (const f of ['web/src/utils/host-connect.ts', 'web/src/components/common/NotificationHostRow.tsx']) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8')).toMatch(/hostConnectedWords\(status, serverNow\(\)\)/)
    }
  })
})
