/**
 * Ratchet: every switch a session hook reads is in SESSION_HOOK_SWITCHES (tests/helpers/
 * session-hook-switches.ts), the one list the "every hook off" tests turn off. A new hook with
 * its own `WALNUT_X=0` fails here until the list names it (2026-12-04: the readback check's
 * switch was missing from a hand-kept list, and main's deep test went red).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { SESSION_HOOK_SWITCHES } from '../helpers/session-hook-switches.js'

const PROVIDERS = path.join(import.meta.dirname, '..', '..', 'src', 'providers')

/** The modules sessionSettingsHooks() mounts: its own `./<name>.js` imports. */
function mountedHookFiles(): string[] {
  const src = fs.readFileSync(path.join(PROVIDERS, 'session-settings-hooks.ts'), 'utf8')
  return [...src.matchAll(/from '\.\/([\w-]+)\.js'/g)].map((m) => path.join(PROVIDERS, `${m[1]}.ts`))
}

describe('session hook switches', () => {
  it('lists every switch a mounted hook reads', () => {
    const files = mountedHookFiles()
    expect(files.length).toBeGreaterThan(10)
    const read = new Set<string>()
    for (const f of files) {
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/env\.(WALNUT_[A-Z_]+) *[!=]== *'0'/g)) read.add(m[1])
    }
    expect([...read].sort(), 'a hook reads a switch the list lacks: add it to SESSION_HOOK_SWITCHES').toEqual([...SESSION_HOOK_SWITCHES].sort())
  })
})
