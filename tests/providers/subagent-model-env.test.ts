/**
 * The engine split's subagent model (core/agents/engine-split.ts `subagent_model`) reaches a
 * session as Claude Code's default subagent model in the `--settings` env, and every cold respawn builds it again:
 *   - subagentModelEnv: the default for one CLI value, nothing for anything else, and never the force flag;
 *   - resumeProfileOpts: the opts of a cold resume keep it, also when it is the only field set.
 * The whole path (first spawn and a cold resume from the record) runs in tests/e2e/engine-split.test.ts.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-subagent-model-env'))

import { buildSessionSettings, subagentModelEnv } from '../../src/providers/claude-session-settings.js'
import { resumeProfileOpts } from '../../src/providers/claude-code-session.js'

describe('subagentModelEnv', () => {
  it('sets Claude Code\'s default subagent model for a model value, never a flag that overrides a named one', () => {
    // 2026-12-19: CLAUDE_CODE_SUBAGENT_MODEL_FORCE ran a session's `sol` reviewer and its Opus code reviewer on Sonnet.
    for (const model of ['sonnet', 'opus', 'fable', 'gpt-6.2-sol', 'us.anthropic.claude-sonnet-5-5-v1:0', 'claude-sonnet-5[1m]']) {
      expect(subagentModelEnv(model)).toEqual({ CLAUDE_CODE_SUBAGENT_MODEL: model })
    }
  })

  it('gives nothing when unset or when the value is not one CLI value', () => {
    expect(subagentModelEnv(undefined)).toEqual({})
    expect(subagentModelEnv('')).toEqual({})
    for (const bad of ['--model', 'a b', 'sonnet;rm -rf', '$(x)', '-x', 'a'.repeat(129), 'x>y']) expect(subagentModelEnv(bad)).toEqual({})
  })

  it('lands in the settings env beside the session\'s other variables, and nowhere when none', () => {
    const withIt = buildSessionSettings({ env: {}, slim: true, sessionEnv: { A: '1', ...subagentModelEnv('sonnet') } })
    expect(withIt.env).toEqual({ A: '1', CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' })
    expect(buildSessionSettings({ env: {}, slim: true, sessionEnv: { ...subagentModelEnv(undefined) } })).not.toHaveProperty('env')
  })
})

describe('resumeProfileOpts', () => {
  it('keeps the subagent model when it is the only field set', () => {
    expect(resumeProfileOpts(undefined, undefined, undefined, undefined, 'sonnet')).toEqual({ subagentModel: 'sonnet' })
  })

  it('keeps it beside the profile, lane, rewind cut and line uuid, and adds nothing when unset', () => {
    const profile = { systemPrompt: 'p' } as Parameters<typeof resumeProfileOpts>[0]
    expect(resumeProfileOpts(profile, 'lane-1', 'cut-uuid', 'line-uuid', 'opus')).toEqual({
      profile, lane: 'lane-1', resumeSessionAt: 'cut-uuid', uuid: 'line-uuid', subagentModel: 'opus' })
    expect(resumeProfileOpts(profile, undefined)).toEqual({ profile })
    expect(resumeProfileOpts(undefined, undefined)).toBeUndefined()
  })
})

describe('no Walnut source overrides a subagent model a session named', () => {
  // The class: Claude Code's flags that make one model win over the model an Agent call passes, a hook sets or an agent
  // type defines (FORCE; the workflow model, which also drops a workflow agent's own model). Walnut sets neither.
  it.each(['CLAUDE_CODE_SUBAGENT_MODEL_FORCE', 'CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL'])('%s appears in no source, script or web file', async (flag) => {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const root = path.resolve(import.meta.dirname, '../..')
    const hits: string[] = []
    for (const dir of ['src', 'scripts', 'web/src']) {
      for (const rel of await fs.readdir(path.join(root, dir), { recursive: true })) {
        if (!/\.(ts|tsx|js|mjs|cjs|sh)$/.test(rel) || rel.includes('node_modules')) continue
        if ((await fs.readFile(path.join(root, dir, rel), 'utf8')).includes(flag)) hits.push(path.join(dir, rel))
      }
    }
    expect(hits).toEqual([])
  })
})
