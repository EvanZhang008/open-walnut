/**
 * Every field the server computes from its own clock when it builds a host status frame is a
 * clock field of the browser's store (HOST_STATUS_CLOCK_FIELDS, web/src/hooks/useHostStatus.ts).
 * The store keeps a host's object, and draws nothing, when a frame differs from it only in those
 * fields: a field measured at the read that is missing from the list makes every re-read of a
 * host a change again (a failed host's retryInMs counted down on each read, so every frame of a
 * failed host drew every open chat's host notice). It reads the two builders, getDaemonConnectState
 * (src/providers/daemon-connection.ts) and buildHostStatus / offHostStatus
 * (src/core/hosts/host-status.ts), for each field set from `now`.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('@/api/hosts', () => ({ fetchHostStatus: vi.fn(() => new Promise(() => {})), connectHost: vi.fn(), checkHostReadiness: vi.fn() }))
vi.mock('@/api/ws', () => ({ wsClient: { state: 'connected', onEvent() {}, offEvent() {} } }))

import { HOST_STATUS_CLOCK_FIELDS } from '@/hooks/useHostStatus'

const root = path.resolve(__dirname, '../..')

/** The body of a top-level function, after its parameters, to the first line that closes it. */
function body(file: string, name: string): string {
  const src = fs.readFileSync(path.join(root, file), 'utf8')
  const start = src.search(new RegExp(`^(export )?function ${name}\\(`, 'm'))
  expect(start, `${name} in ${file}`).toBeGreaterThanOrEqual(0)
  return src.slice(src.indexOf(' {\n', start), src.indexOf('\n}\n', start))
}

/** Fields assigned from an expression that reads `now` (an object key, or `state.x =` / `status.x =`). */
function fieldsFromNow(code: string): string[] {
  const found = new Set<string>()
  // A key's value runs to the next key on its line (`a: 0, b: now`), commas inside a call included.
  for (const m of code.matchAll(/(?:^|[{,\s])(\w+):\s*(.*?)(?=,\s*(?:\.\.\.|\w+:)|$)/gm)) if (/\bnow\b/.test(m[2])) found.add(m[1])
  for (const m of code.matchAll(/\b(?:state|status)\.(\w+)\s*=\s*([^\n;]*)/g)) if (/\bnow\b/.test(m[2])) found.add(m[1])
  return [...found].sort()
}

describe('host status fields measured at the server clock', () => {
  const builders: Array<[string, string]> = [
    ['src/providers/daemon-connection.ts', 'getDaemonConnectState'],
    ['src/core/hosts/host-status.ts', 'buildHostStatus'],
    ['src/core/hosts/host-status.ts', 'offHostStatus'],
  ]
  for (const [file, name] of builders) {
    it(`${name}: each field it sets from now is a clock field of the store`, () => {
      const fields = fieldsFromNow(body(file, name))
      expect(fields.length, `${name} sets some field from now (the reader still finds them)`).toBeGreaterThan(0)
      expect(fields.filter((f) => !(HOST_STATUS_CLOCK_FIELDS as readonly string[]).includes(f))).toEqual([])
    })
  }
})
