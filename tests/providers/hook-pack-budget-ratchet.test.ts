/**
 * Ratchet: a session's hooks, packed for a host server that takes them in one settings string, stay
 * within their budget (tests/helpers/hook-pack-budget.ts).
 *
 * 2026-12-17 a hook's program grew by 3 KB packed and took the string past its budget; the tests
 * that measure it start a host server (tests/providers/spawn-template-parity.test.ts), so no land's
 * fast tests ran them and main went red for the next hook change. This one builds the template and
 * nothing else, so every land runs it, whichever hook it changed.
 */
import os from 'node:os'
import { describe, expect, it } from 'vitest'
import { hookArgsFor, packedHookCommand, HOOK_PACK_MIN_CHARS } from '../../src/providers/hook-files.js'
import { buildHostSpawnTemplate } from '../../src/providers/spawn-template.js'
import { HOOK_ROOM_CHARS, PACKED_HOOKS_MAX_CHARS } from '../helpers/hook-pack-budget.js'

type Hooks = Record<string, Array<{ hooks: Array<{ command: string }> }>>

describe('the hooks of a session, packed in one settings string', () => {
  const template = buildHostSpawnTemplate({ home: os.tmpdir(), hostKey: 'marina', cwd: os.tmpdir(), env: {}, now: 1 })
  const settingsOf = (argv: ReadonlyArray<unknown>) => argv[argv.indexOf('--settings') + 1] as string
  const packed = settingsOf(hookArgsFor({ hasCapability: () => false }, template.argv))

  it('stay within the budget, and the budget within the room of one argv string', () => {
    expect(PACKED_HOOKS_MAX_CHARS).toBeLessThan(HOOK_ROOM_CHARS)
    const hooks = JSON.parse(settingsOf(template.argv)).hooks as Hooks
    // What each hook takes, largest first: the failure names where the room went.
    const sizes = Object.entries(hooks)
      .flatMap(([event, groups]) => groups.flatMap((g) => g.hooks.map((h) => ({ event, chars: h.command.length >= HOOK_PACK_MIN_CHARS ? packedHookCommand(h.command).length : h.command.length, opens: h.command.split('\n')[0].slice(0, 60) }))))
      .sort((a, b) => b.chars - a.chars)
      .slice(0, 6)
      .map((s) => `${s.chars} ${s.event}: ${s.opens}`)
    expect(packed.length, `the packed hooks take ${packed.length} of ${PACKED_HOOKS_MAX_CHARS} characters; the largest:\n${sizes.join('\n')}`).toBeLessThan(PACKED_HOOKS_MAX_CHARS)
  })

  it('measures the string an older host server gets: the long hooks are packed in it', () => {
    expect(packed).toContain('walnut_hook=')
    expect(packed.length).toBeLessThan(settingsOf(template.argv).length)
  })
})
