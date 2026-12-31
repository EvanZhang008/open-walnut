/**
 * The two language settings reach a host replica's sessions: the leader's config copy carries
 * them in the copy-only row `user_languages` (replication/config-allowlist.ts), the replica's config
 * read folds them back into `session` (config-manager.ts replicaConfig), and its prompt inputs read
 * them there. The copy's session row leaves them out, so without the extra row a host would build every
 * instruction notice without them and a new Reply language would never reach the sessions it judges.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-languages-copy'))
/** This process as a host replica program, and what its config copy holds. */
let replica = true
let copy: Record<string, unknown> | null = null
const copyVersions = new WeakMap<object, number>()
let copiesSeen = 0
const copyVersion = (c: object | null): number => {
  if (!c) return 0
  if (!copyVersions.has(c)) copyVersions.set(c, ++copiesSeen)
  return copyVersions.get(c)!
}
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/server-role.js')>()),
  isHostReplicaProgram: () => replica,
  isFollower: () => replica,
}))
vi.mock('../../../src/core/replication/kinds/config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/replication/kinds/config.js')>()),
  readConfigCopy: async () => copy,
  // A new copy is a new version, as a round makes one (getConfig keeps what it built per version).
  configCopyVersion: () => copyVersion(copy),
}))
import { configCopyRows } from '../../../src/core/replication/config-allowlist.js'
import { getConfig } from '../../../src/core/config-manager.js'
import { currentCodexProviderGuard, currentOutwardLanguage, currentReplyLanguage, refreshReplyLanguage } from '../../../src/core/sessions/reply-language-context.js'
import { goneKnownHere } from '../../../src/core/sessions/block-sources.js'

const OUTWARD = { language: 'English', tools: ['mcp__chat__post_message'], commands: [] }
/** A leader that runs sessions on a host: the copy-only rows go out. */
const speaking = (session: Record<string, unknown>) => ({ version: 1, session, hosts: { 'box-one': { hostname: 'box-one.example', runs_sessions: true } } })

beforeEach(() => {
  replica = true
  copy = null
})

describe('the copy-only user_languages row', () => {
  it('carries both settings from the session section, and nothing config.yaml says under its own name', () => {
    replica = false
    const r = configCopyRows({ ...speaking({ reply_language: 'Talk to the user in Esperanto.', outward_language: OUTWARD }), user_languages: { reply_language: 'forged' } } as never)
    expect(r.refused).toEqual([])
    expect(r.rows.find((x) => x.key === 'user_languages')?.value).toEqual({ reply_language: 'Talk to the user in Esperanto.', outward_language: OUTWARD })
    // The session row still leaves them out: an older replica takes that row as before.
    const session = r.rows.find((x) => x.key === 'session')?.value as Record<string, unknown> | undefined
    expect(session?.reply_language).toBeUndefined()
    expect(session?.outward_language).toBeUndefined()
  })

  it('is {} while neither is set, so a replica can tell a cleared setting', () => {
    replica = false
    expect(configCopyRows(speaking({ reply_language: '  ', outward_language: { tools: ['x'] } }) as never).rows.find((x) => x.key === 'user_languages')?.value).toEqual({})
  })
})

describe('a host replica reads its languages from the row', () => {
  it('every reader of its config sees them in session, and its prompt inputs read them', async () => {
    copy = { version: 1, session: { cron_policy: 'session-only' }, user_languages: { reply_language: 'Talk to the user in Esperanto.', outward_language: OUTWARD } }
    const config = await getConfig()
    expect(config.session?.reply_language).toBe('Talk to the user in Esperanto.')
    expect(config.session?.outward_language).toEqual(OUTWARD)
    expect(config.session?.cron_policy).toBe('session-only')
    await refreshReplyLanguage()
    expect(currentReplyLanguage()).toBe('Talk to the user in Esperanto.')
    expect(currentOutwardLanguage()?.language).toBe('English')
    expect(goneKnownHere('reply-language')).toBe(true)
  })

  it('a cleared setting ({}) reads as none and may be told gone; no row at all (an older leader) says nothing', async () => {
    copy = { version: 1, session: {}, user_languages: {} }
    await refreshReplyLanguage()
    expect(currentReplyLanguage()).toBeNull()
    expect(goneKnownHere('reply-language')).toBe(true)
    expect(goneKnownHere('outward-language')).toBe(true)
    copy = { version: 1, session: {} }
    await refreshReplyLanguage()
    expect(goneKnownHere('reply-language')).toBe(false)
    expect(goneKnownHere('outward-language')).toBe(false)
  })
})

// The guard is a setting, off by default. A host that starts its own sessions reads its own copy, so the
// copy must carry the setting: without it, sessions started there lose the hook while the guard is on.
describe('the Codex provider guard reaches a host that starts its own sessions', () => {
  const guardRow = (session: Record<string, unknown>) => configCopyRows(speaking(session) as never).rows.find((x) => x.key === 'codex_provider_guard')?.value
  it('is copied as its own row while on, and not at all while off', () => {
    replica = false
    expect(guardRow({ codex_provider_guard: true })).toBe(true)
    expect(guardRow({})).toBeUndefined()
    expect(guardRow({ codex_provider_guard: false })).toBeUndefined()
  })

  it('the replica reads it as the session setting, and a session it starts gets the hook', async () => {
    copy = { version: 1, session: { cron_policy: 'session-only' }, codex_provider_guard: true }
    expect((await getConfig()).session?.codex_provider_guard).toBe(true)
    await refreshReplyLanguage()
    expect(currentCodexProviderGuard()).toBe(true)
    copy = { version: 1, session: {} }
    await refreshReplyLanguage()
    expect(currentCodexProviderGuard()).toBe(false)
  })
})

describe('the Codex default preset reaches a host that starts its own sessions', () => {
  it('is copied as its own row where set, and read back as the session setting', async () => {
    replica = false
    const row = (session: Record<string, unknown>) => configCopyRows(speaking(session) as never).rows.find((x) => x.key === 'codex_default_mode')?.value
    expect(row({ codex_default_mode: 'agent-full-access' })).toBe('agent-full-access')
    expect(row({})).toBeUndefined()
    replica = true
    copy = { version: 1, session: { cron_policy: 'session-only' }, codex_default_mode: 'agent-full-access' }
    expect((await getConfig()).session?.codex_default_mode).toBe('agent-full-access')
  })
})
