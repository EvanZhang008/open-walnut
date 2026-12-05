/**
 * Class guard (2026-12-05, CI: a leader not ready in time still wrote its launcher ready mark on its way out): every
 * place in src/ where a process sends itself SIGTERM to end the planned way first decides its end
 * (src/providers/launcher-leaving.ts decideLauncherEnd), so it writes no ready mark after it; or it is listed below with
 * the place that decides for it. A new self-SIGTERM fails this until it does one or the other.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
/** Self-SIGTERMs whose end another place decides: file -> where. */
const DECIDED_ELSEWHERE: Record<string, string> = {
  'src/core/companion-build/box.ts': 'the server\'s own stop-signal handler (src/web/server.ts fatalSignal) decides it',
}

describe('a process that ends itself decides its end first', () => {
  it('every self-SIGTERM in src/ sits in a file that calls decideLauncherEnd, or names who decides for it', () => {
    const out = execFileSync('git', ['grep', '-n', '-E', "process\\.kill\\(process\\.pid, ('SIGTERM'|name)\\)", '--', 'src'], { cwd: ROOT, encoding: 'utf8' })
    const files = [...new Set(out.trim().split('\n').filter(Boolean).map((l) => l.split(':')[0]!))]
    expect(files.length).toBeGreaterThanOrEqual(3)
    const bare = files.filter((f) => !DECIDED_ELSEWHERE[f] && !fs.readFileSync(path.join(ROOT, f), 'utf8').includes('decideLauncherEnd()'))
    expect(bare, 'a process that sends itself SIGTERM must call decideLauncherEnd() first (launcher-leaving.ts)').toEqual([])
    for (const f of Object.keys(DECIDED_ELSEWHERE)) expect(files, `${f} no longer ends itself: drop it from the list`).toContain(f)
  })
})
