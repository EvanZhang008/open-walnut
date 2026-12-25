/** The deploy queue's own record of a deploy that served is what says a source checkout goes live by itself. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { deployedByQueue } from '../../../src/core/self-update/deployed-by-queue.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-queue-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const NOW = Date.parse('2026-12-25T22:00:00Z'), env = { WALNUT_DEPLOY_QUEUE_DIR: dir }

describe('deployedByQueue', () => {
  it('is false with no record, a stale one or a broken one, and true after a recent deploy', async () => {
    expect(await deployedByQueue(env, NOW)).toBe(false)
    for (const [text, says] of [[`${NOW / 1000 - 600}\n`, true], [`${NOW / 1000 - 40 * 86400}\n`, false], ['nonsense', false], ['', false]] as const) {
      fs.writeFileSync(path.join(dir, 'last-restart'), text)
      expect(await deployedByQueue(env, NOW), text).toBe(says)
    }
  })
  it('reads the place scripts/lib/deploy-queue.sh writes', () => {
    const sh = fs.readFileSync(path.resolve(__dirname, '../../../scripts/lib/deploy-queue.sh'), 'utf8')
    expect(sh).toContain('"${XDG_STATE_HOME:-$HOME/.local/state}/open-walnut/deploy-queue"')
    expect(sh).toContain('dq_put "$q/last-restart" "$(date +%s)"')
  })
})
