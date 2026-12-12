/**
 * Guard: what a route sends a runner before it subscribes is kept for it (event-bus.ts
 * holdUntilSubscribed), so a session started the moment a restarted server answers is not lost
 * (2026-12-12: 6 of 6 such sessions died; tests/e2e/session-at-boot-e2e.test.ts runs one).
 *
 * The class: a bus subscriber startServer starts after it listens. This fails when such an init
 * moves after the listen without its name in RUNNERS_AFTER_LISTEN, when the names the runners
 * subscribe under change, or when the hold no longer comes before the listen.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8')

function body(src: string, signature: string): string {
  const at = src.indexOf(signature)
  expect(at, signature).toBeGreaterThanOrEqual(0)
  return src.slice(at, src.indexOf('\n}\n', at))
}

describe('the runners started after listen are held for from the boot\'s start', () => {
  const server = read('src/web/server.ts')
  const start = body(server, 'export async function startServer(')
  const listed = (/const RUNNERS_AFTER_LISTEN = \[([^\]]*)\]/.exec(server)?.[1] ?? '').match(/'[^']+'/g)?.map((s) => s.slice(1, -1)) ?? []

  it('holds each before the listen, and each runner subscribes under its listed name', () => {
    expect(listed).toEqual(['session-runner', 'subagent-runner'])
    const hold = start.indexOf('bus.holdUntilSubscribed(name)')
    const listen = start.indexOf('handover.listenThroughFront(')
    expect(hold).toBeGreaterThan(0)
    expect(listen).toBeGreaterThan(hold)
    for (const [init, file, name] of [['sessionRunner.init(', 'src/providers/claude-code-session.ts', 'session-runner'], ['subagentRunner.init(', 'src/providers/subagent-runner.ts', 'subagent-runner']] as const) {
      expect(start.indexOf(init), init).toBeGreaterThan(listen)
      expect(read(file), file).toContain(`bus.subscribe('${name}'`)
      expect(listed).toContain(name)
    }
  })

  it('a stop drops what was kept for a boot that never reached its runners', () => {
    const stop = body(server, 'export async function stopServer(')
    expect(stop).toMatch(/for \(const name of RUNNERS_AFTER_LISTEN\) bus\.stopHolding\(name\)/)
  })
})
