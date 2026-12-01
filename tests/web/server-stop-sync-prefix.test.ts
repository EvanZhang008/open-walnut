/**
 * stopServer's first steps run before any await (src/web/server.ts): the daemon dial gate closes, the doors shut and the
 * lane stops at the entry, so a dial or a send that races the stop is refused from its first moment
 * (tests/e2e/server-shutdown-bounded.test.ts proves it on a real server). 2026-12-01: an awaited step added above
 * them (the solo send ledger's close) let a dial through. Every awaited step goes below beginShutdownSteps; this
 * fails on any new await above it, whatever it is.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SERVER = path.join(__dirname, '..', '..', 'src', 'web', 'server.ts')

/** The body of stopServer up to its main beginShutdownSteps call, without the handed-over standby's own early return. */
function syncPrefix(): string {
  const src = fs.readFileSync(SERVER, 'utf8')
  const start = src.indexOf('export async function stopServer(')
  expect(start, 'stopServer is in src/web/server.ts').toBeGreaterThan(-1)
  const body = src.slice(start)
  // At the function's own indent (two spaces): the standby branch's call is indented deeper.
  const main = body.indexOf('\n  beginShutdownSteps({ bailMs: opts.bailMs })\n')
  expect(main, 'stopServer calls beginShutdownSteps at its top level').toBeGreaterThan(-1)
  const prefix = body.slice(0, main)
  // The standby branch starts its own steps before it awaits, and returns: it is not part of the prefix.
  const branch = prefix.indexOf('\n  if (handedOverServer) {\n')
  const branchEnd = branch < 0 ? -1 : prefix.indexOf('\n  }\n', branch)
  return branch < 0 || branchEnd < 0 ? prefix : prefix.slice(0, branch + 1) + prefix.slice(branchEnd + 5)
}

describe('stopServer: nothing is awaited before its first steps', () => {
  it('no await above the main beginShutdownSteps call (comments aside)', () => {
    const code = syncPrefix().split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    // A line that starts work and awaits nothing of it (void ...then(async ...)) does not hold the prefix up.
    const awaits = code.split('\n').filter((l) => /\bawait\b/.test(l) && !/^\s*void /.test(l))
    expect(awaits).toEqual([])
  })

  it('the dial gate closes in that prefix', () => {
    expect(syncPrefix()).toContain('closeDaemonDials()')
  })
})
