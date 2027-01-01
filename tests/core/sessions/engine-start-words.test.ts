/**
 * Why an engine cannot run on a machine, in a person's words (engine-start-words.ts): every kind Walnut
 * knows, and a start refused on this machine, which used to read "No system Codex executable was found
 * ... set WALNUT_CODEX_PATH to an executable outside node_modules".
 */
import { describe, expect, it } from 'vitest'
import { engineMissingNext, engineMissingWords, startFailureWords } from '../../../src/core/sessions/engine-start-words.js'
import { probeEngine, type EngineMissingKind } from '../../../src/core/agents/engine-probe.js'
import { resolveEngineExecutable } from '../../../src/providers/acp-session.js'

/** What no person should have to read: a variable, a command in backticks, a path's innards, Walnut's own parts. */
const PROGRAMMER = /WALNUT_|`|node_modules|npm |PATH\b|ACP engines|adapter|bun\b|executable/

const KINDS: Record<EngineMissingKind, string> = {
  not_installed: 'Codex is not installed on Build box',
  bad_path: 'Walnut cannot find Codex on Build box: the place set for it holds no program',
  walnut_part: 'Walnut on Build box needs an update before it can run Codex',
  not_set_up: 'Codex is not set up: add its command in Settings > Sessions',
  not_starting: 'Codex does not start on Build box',
  other_machine: 'Codex runs on this Mac only',
}

describe('engineMissingWords', () => {
  it('says every kind plainly, naming the machine, with what to do', () => {
    for (const [kind, words] of Object.entries(KINDS) as Array<[EngineMissingKind, string]>) {
      const reason = kind === 'other_machine' ? words : 'set WALNUT_CODEX_PATH or `npm install -g it`'
      expect(engineMissingWords('codex', 'Build box', { kind, reason })).toBe(words)
      expect(engineMissingNext({ kind })).toMatch(/pick another engine\.$/i)
    }
    // A reason of no known kind (an older host's) is not shown raw.
    expect(engineMissingWords('codex', 'Build box', { reason: 'its adapter kind is unknown' })).toBe('Codex cannot run on Build box now')
    expect(engineMissingWords('claude', 'Build box', { kind: 'not_installed', reason: null })).toBe('Claude Code is not installed on Build box')
  })

  it('every reason this machine\'s own probe gives has a kind, so it is said plainly', async () => {
    const none = { systemDirectories: [], loadConfig: async () => ({}), maxAgeMs: 0 }
    const cases: Array<[Parameters<typeof probeEngine>[0], NodeJS.ProcessEnv, EngineMissingKind]> = [
      ['codex', { HOME: '/nowhere' }, 'not_installed'],
      ['codex', { HOME: '/nowhere', WALNUT_CODEX_PATH: '/nowhere/codex' }, 'bad_path'],
      ['custom', { HOME: '/nowhere' }, 'not_set_up'],
    ]
    for (const [engine, env, kind] of cases) {
      const a = await probeEngine(engine, { ...none, env })
      expect(a, `${engine} ${kind}`).toMatchObject({ installed: false, kind })
      expect(engineMissingWords(engine, 'Build box', a)).not.toMatch(PROGRAMMER)
    }
  })
})

describe('startFailureWords', () => {
  it('a start this machine refused for a missing program names no variable and no path', () => {
    let err: unknown
    try { resolveEngineExecutable({ engine: 'codex', env: { HOME: '/nowhere' }, systemDirectories: [] }) } catch (e) { err = e }
    expect(String(err)).toMatch(PROGRAMMER)
    expect(startFailureWords(err, { engine: 'codex', host: 'box-7', hostName: 'Build box' })).toBe('Codex is not installed on Build box, or Walnut cannot find it there')
  })

  it('a host whose Walnut server cannot run the engine is told as an update it needs', () => {
    const err = Object.assign(new Error('Codex cannot run on box-7: its Walnut server does not run ACP engines'), { startKind: 'acp_unsupported' })
    expect(startFailureWords(err, { engine: 'codex', host: 'box-7', hostName: 'Build box' })).toBe('Walnut on Build box needs an update before it can run Codex')
  })
})
