/**
 * spawn-prefix: a fork must reproduce the parent's LIVE argv prefix, never a
 * fresh build. Pure parsing + the source-order resolver with injected readers;
 * nothing here touches a daemon, a process or the filesystem.
 */

import { describe, it, expect, vi } from 'vitest'
import {
  MAX_SPAWN_PROMPT_BYTES,
  parseSpawnPrefixFromArgs,
  readParentSpawnPrefix,
  spawnPrefixFromRecord,
} from '../../src/core/sessions/spawn-prefix.js'
import type { SessionRecord } from '../../src/core/types.js'

const LIVE_ARGS = [
  'claude', '-p', '--output-format', 'stream-json', '--verbose',
  '--permission-mode', 'bypassPermissions',
  '--model', 'global.anthropic.claude-fable-5[1m]',
  '--effort', 'max',
  '--resume', 'c6ce9199-ca8b-4bd2-a111-0b19a9285515',
  '--append-system-prompt', 'You are a coding session opened by Walnut.\n\nExact bytes — 你好.',
  '--input-format', 'stream-json',
]

function parent(extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: 'c6ce9199-ca8b-4bd2-a111-0b19a9285515',
    taskId: 'task-1', project: 'proj', process_status: 'running', mode: 'bypass',
    last_status_change: 't', startedAt: 't', lastActiveAt: 't', messageCount: 3, type: 'interactive',
    host: 'clouddev',
    ...extra,
  } as SessionRecord
}

describe('parseSpawnPrefixFromArgs', () => {
  it('reads the append prompt, model, effort and permission mode verbatim', () => {
    const p = parseSpawnPrefixFromArgs(LIVE_ARGS)
    expect(p.appendSystemPrompt).toBe('You are a coding session opened by Walnut.\n\nExact bytes — 你好.')
    expect(p.model).toBe('global.anthropic.claude-fable-5[1m]')
    expect(p.effort).toBe('max')
    expect(p.permissionMode).toBe('bypassPermissions')
    expect(p.source).toBe('live-process')
  })

  it('reports an explicit NONE when the process runs without an append prompt', () => {
    const p = parseSpawnPrefixFromArgs(LIVE_ARGS.filter((a, i, all) =>
      a !== '--append-system-prompt' && all[i - 1] !== '--append-system-prompt'))
    expect(p.appendSystemPrompt).toBeNull()
    expect(p.model).toBe('global.anthropic.claude-fable-5[1m]')
  })

  it('treats a dangling flag or a flag-shaped value as absent', () => {
    expect(parseSpawnPrefixFromArgs(['claude', '--append-system-prompt']).appendSystemPrompt).toBeNull()
    expect(parseSpawnPrefixFromArgs(['claude', '--model', '--effort', 'max']).model).toBeUndefined()
    expect(parseSpawnPrefixFromArgs(['claude', '--effort', 'turbo']).effort).toBeUndefined()
  })

  it('refuses an oversized prompt (spawn-argv safety cap)', () => {
    const p = parseSpawnPrefixFromArgs(['claude', '--append-system-prompt', 'x'.repeat(MAX_SPAWN_PROMPT_BYTES + 1)])
    expect(p.appendSystemPrompt).toBeNull()
  })
})

describe('spawnPrefixFromRecord', () => {
  it('returns the stored prompt', () => {
    expect(spawnPrefixFromRecord({ appliedAppendSystemPrompt: 'stored' }))
      .toEqual({ appendSystemPrompt: 'stored', source: 'record' })
  })
  it("'' means the parent was launched without one (known, not unknown)", () => {
    expect(spawnPrefixFromRecord({ appliedAppendSystemPrompt: '' }))
      .toEqual({ appendSystemPrompt: null, source: 'record' })
  })
  it('undefined is unknown, and still resolves to none (never a fresh build)', () => {
    expect(spawnPrefixFromRecord({})).toEqual({ appendSystemPrompt: null, source: 'unknown' })
  })
})

describe('readParentSpawnPrefix', () => {
  it('prefers the live argv and backfills the record with the actual prompt', async () => {
    const persist = vi.fn(async () => undefined)
    const p = await readParentSpawnPrefix(parent({ appliedAppendSystemPrompt: undefined }), {
      readLiveArgs: async () => LIVE_ARGS, persist,
    })
    expect(p.source).toBe('live-process')
    expect(p.appendSystemPrompt).toContain('opened by Walnut')
    await Promise.resolve()
    expect(persist).toHaveBeenCalledWith('c6ce9199-ca8b-4bd2-a111-0b19a9285515', p.appendSystemPrompt)
  })

  // The record keeps the prompt the CLI sends, which a later launch does not change until the
  // conversation compacts (src/core/sessions/cli-prompt-record.ts): the argv never overwrites it.
  it('keeps the prompt the record holds when the live argv differs', async () => {
    const persist = vi.fn(async () => undefined)
    const noPrompt = LIVE_ARGS.slice(0, LIVE_ARGS.indexOf('--append-system-prompt'))
    const p = await readParentSpawnPrefix(parent({ appliedAppendSystemPrompt: 'recorded by the conversation' }), {
      readLiveArgs: async () => noPrompt, persist,
    })
    expect(p.appendSystemPrompt).toBeNull()
    expect(persist).not.toHaveBeenCalled()
  })

  it('does not write when live and record already agree', async () => {
    const persist = vi.fn(async () => undefined)
    const prompt = LIVE_ARGS[LIVE_ARGS.indexOf('--append-system-prompt') + 1]!
    await readParentSpawnPrefix(parent({ appliedAppendSystemPrompt: prompt }), {
      readLiveArgs: async () => LIVE_ARGS, persist,
    })
    expect(persist).not.toHaveBeenCalled()
  })

  it('falls back to the record when the daemon has no argv (old daemon, dead process, not connected)', async () => {
    const p = await readParentSpawnPrefix(parent({ appliedAppendSystemPrompt: 'stored' }), {
      readLiveArgs: async () => null,
    })
    expect(p).toEqual({ appendSystemPrompt: 'stored', source: 'record' })
  })

  it('a throwing reader degrades to the record, never to a rejection', async () => {
    const p = await readParentSpawnPrefix(parent({}), {
      readLiveArgs: async () => { throw new Error('tunnel down') },
    })
    expect(p).toEqual({ appendSystemPrompt: null, source: 'unknown' })
  })

  // ── The 2026-09-21 "btw is slow" regression ─────────────────────────────────
  // A live session can switch model/effort without respawning, so its argv keeps
  // the LAUNCH values forever. Both are prompt-cache keys, so a fork built from
  // argv pays a full prefix rewrite (and the CLI strips the history's signed
  // thinking as another model's). Argv must lose here.
  describe('model and effort come from current settings, never argv', () => {
    it('the live CLI wins over both argv and the record', async () => {
      const p = await readParentSpawnPrefix(
        parent({ cliModel: 'record-is-also-stale', effort: 'low' }),
        {
          readLiveArgs: async () => LIVE_ARGS,
          liveAppliedSettings: async () => ({
            model: 'global.anthropic.claude-fable-5-1[1m]', effort: 'medium',
          }),
        },
      )
      expect(p.model).toBe('global.anthropic.claude-fable-5-1[1m]')
      expect(p.effort).toBe('medium')
      // The immutable half still comes from argv, byte-exact.
      expect(p.appendSystemPrompt).toBe(LIVE_ARGS[LIVE_ARGS.indexOf('--append-system-prompt') + 1])
      expect(p.permissionMode).toBe('bypassPermissions')
    })

    it('the record wins over argv when no live reader is injected', async () => {
      const p = await readParentSpawnPrefix(
        parent({ cliModel: 'global.anthropic.claude-fable-5-1[1m]', effort: 'medium' }),
        { readLiveArgs: async () => LIVE_ARGS },
      )
      expect(p.model).toBe('global.anthropic.claude-fable-5-1[1m]')
      expect(p.effort).toBe('medium')
    })

    it('an unreachable CLI means unknown, not cleared — the record still applies', async () => {
      for (const liveAppliedSettings of [
        async () => null,
        async () => { throw new Error('control_request timeout') },
      ]) {
        const p = await readParentSpawnPrefix(
          parent({ cliModel: 'global.anthropic.claude-fable-5-1[1m]', effort: 'medium' }),
          { readLiveArgs: async () => LIVE_ARGS, liveAppliedSettings },
        )
        expect(p.model).toBe('global.anthropic.claude-fable-5-1[1m]')
        expect(p.effort).toBe('medium')
      }
    })

    it('argv is the LAST resort, never dropped — a fork with no --model is worse', async () => {
      const p = await readParentSpawnPrefix(parent({}), { readLiveArgs: async () => LIVE_ARGS })
      expect(p.model).toBe('global.anthropic.claude-fable-5[1m]')
      expect(p.effort).toBe('max')
      expect(p.appendSystemPrompt).toContain('opened by Walnut')
    })

    it('a partial answer only overrides the half it knows', async () => {
      const p = await readParentSpawnPrefix(parent({}), {
        readLiveArgs: async () => LIVE_ARGS,
        liveAppliedSettings: async () => ({ model: null, effort: 'medium' }),
      })
      expect(p.effort).toBe('medium')
      expect(p.model).toBe('global.anthropic.claude-fable-5[1m]')
    })

    it('the record path (dead parent) also carries current model and effort', async () => {
      const p = await readParentSpawnPrefix(
        parent({
          appliedAppendSystemPrompt: 'stored',
          cliModel: 'global.anthropic.claude-fable-5-1[1m]',
          effort: 'medium',
        }),
        { readLiveArgs: async () => null },
      )
      expect(p).toEqual({
        appendSystemPrompt: 'stored', source: 'record',
        model: 'global.anthropic.claude-fable-5-1[1m]', effort: 'medium',
      })
    })
  })

  it('local sessions probe the __local__ daemon', async () => {
    const seen: string[] = []
    await readParentSpawnPrefix(parent({ host: undefined }), {
      readLiveArgs: async (hostKey) => { seen.push(hostKey); return null },
    })
    expect(seen).toEqual(['__local__'])
  })

  it('runs the settings read and the argv probe in PARALLEL, not serialized', async () => {
    // Serializing them put a full daemon RTT on the fork's critical path. Pin
    // the overlap: both reads must have STARTED before either resolves.
    const order: string[] = []
    let releaseSettings!: () => void
    let releaseArgs!: () => void
    const settingsGate = new Promise<void>((r) => { releaseSettings = r })
    const argsGate = new Promise<void>((r) => { releaseArgs = r })
    const done = readParentSpawnPrefix(parent({}), {
      liveAppliedSettings: async () => {
        order.push('settings-start')
        await settingsGate
        return { model: 'opus[1m]', effort: 'high' }
      },
      readLiveArgs: async () => {
        order.push('args-start')
        await argsGate
        return LIVE_ARGS
      },
    })
    await Promise.resolve() // let both readers begin
    expect(order).toEqual(['settings-start', 'args-start'])
    releaseSettings(); releaseArgs()
    const p = await done
    expect(p.model).toBe('opus[1m]')
    expect(p.source).toBe('live-process')
  })
})
