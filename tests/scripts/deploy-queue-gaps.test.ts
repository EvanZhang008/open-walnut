/**
 * The deploy queue's stretches for a busy Mac and tight memory reach past its base gap
 * (scripts/lib/deploy-queue.sh DQ_BUSY_GAP, DQ_MEM_GAP). 2026-11-26 the gap went to 1200 s while
 * they stayed at 1200 and 600, so neither stretched anything until 11-30: a busy Mac restarted
 * production on the base gap like an idle one. Each default is read from the script itself.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = fs.readFileSync(path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh'), 'utf8')
function defaultOf(name: string, env: string): number {
  const m = SRC.match(new RegExp(`^${name}="\\$\\{${env}:-(\\d+)\\}"$`, 'm'))
  if (!m) throw new Error(`no default for ${name} (${env}) in deploy-queue.sh`)
  const fallback = SRC.match(new RegExp(`\\|\\| ${name}=(\\d+)$`, 'm'))
  expect(fallback?.[1], `${name}'s fallback matches its default`).toBe(m[1])
  return Number(m[1])
}

describe('deploy queue gaps', () => {
  it('a busy Mac and tight memory each stretch the gap past its base', () => {
    const gap = defaultOf('DQ_GAP', 'WALNUT_DEPLOY_MIN_GAP_SECS')
    const busy = defaultOf('DQ_BUSY_GAP', 'WALNUT_DEPLOY_BUSY_GAP_SECS')
    const mem = defaultOf('DQ_MEM_GAP', 'WALNUT_DEPLOY_MEM_GAP_SECS')
    expect(busy).toBeGreaterThan(gap)
    expect(mem).toBeGreaterThan(gap)
    expect(mem).toBeLessThanOrEqual(busy)
  })
})
