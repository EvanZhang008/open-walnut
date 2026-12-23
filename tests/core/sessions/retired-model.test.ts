import { describe, expect, it } from 'vitest'
import { successorForRetiredModel, withoutOwnRows } from '../../../src/core/sessions/retired-model.js'
import type { SessionModelCatalogEntry } from '../../../src/core/types.js'

// Rows exactly as the host CLI answered list_models after Fable 5, Opus 5 and
// Opus 4.8 left the menu (2026-09-28).
const CATALOG: SessionModelCatalogEntry[] = [
  { value: 'default', displayName: 'Default', resolvedModel: 'global.anthropic.claude-opus-5-5[1m]' },
  { value: 'global.anthropic.claude-fable-5-1[1m]', displayName: 'Fable' },
  { value: 'global.anthropic.claude-sonnet-5', displayName: 'Sonnet' },
  { value: 'global.anthropic.claude-opus-5-5[1m]', displayName: 'Opus' },
  { value: 'haiku', displayName: 'Haiku' },
  { value: 'gpt-6-astra', displayName: 'GPT-6 Astra' },
  { value: 'gpt-6-sol', displayName: 'GPT-6 Sol' },
]

describe('successorForRetiredModel', () => {
  it('moves a retired version to the one row of its family', () => {
    expect(successorForRetiredModel(CATALOG, 'global.anthropic.claude-fable-5[1m]'))
      .toBe('global.anthropic.claude-fable-5-1[1m]')
    expect(successorForRetiredModel(CATALOG, 'global.anthropic.claude-fable-5'))
      .toBe('global.anthropic.claude-fable-5-1[1m]')
    expect(successorForRetiredModel(CATALOG, 'global.anthropic.claude-opus-5[1m]'))
      .toBe('global.anthropic.claude-opus-5-5[1m]')
    expect(successorForRetiredModel(CATALOG, 'us.anthropic.claude-opus-4-8[1m]'))
      .toBe('global.anthropic.claude-opus-5-5[1m]')
  })

  it('leaves a model the host still offers alone', () => {
    for (const offered of ['global.anthropic.claude-fable-5-1[1m]', 'default', 'haiku', 'gpt-6-sol']) {
      expect(successorForRetiredModel(CATALOG, offered)).toBeNull()
    }
  })

  it('leaves another spelling of the same version alone', () => {
    // Allowed by availableModels even though it is not its own menu row.
    expect(successorForRetiredModel(CATALOG, 'claude-opus-5-5')).toBeNull()
    expect(successorForRetiredModel(CATALOG, 'claude-fable-5-1[1m]')).toBeNull()
  })

  it('does not guess for aliases, custom models, or unknown families', () => {
    expect(successorForRetiredModel(CATALOG, 'fable[1m]')).toBeNull()
    expect(successorForRetiredModel(CATALOG, 'gpt-5.6-sol')).toBeNull()
    expect(successorForRetiredModel(CATALOG, 'my-proxy-model')).toBeNull()
    expect(successorForRetiredModel(CATALOG, undefined)).toBeNull()
  })

  it('does not guess when the host catalog is missing or ambiguous', () => {
    expect(successorForRetiredModel([], 'global.anthropic.claude-fable-5[1m]')).toBeNull()
    const two: SessionModelCatalogEntry[] = [
      { value: 'global.anthropic.claude-fable-5-1[1m]', displayName: 'Fable 5.1' },
      { value: 'global.anthropic.claude-fable-5-2[1m]', displayName: 'Fable 5.2' },
    ]
    expect(successorForRetiredModel(two, 'global.anthropic.claude-fable-5[1m]')).toBeNull()
    // A family row with no version to compare (bare alias) is not a successor.
    expect(successorForRetiredModel(CATALOG, 'global.anthropic.claude-haiku-4-5-20251001-v1:0')).toBeNull()
  })

  it('moves a Haiku 4.5 session to the haiku row once that row resolves to Haiku 5.5', () => {
    const rows: SessionModelCatalogEntry[] = [
      { value: 'haiku', resolvedModel: 'global.anthropic.claude-haiku-5-5[1m]', displayName: 'Haiku' },
    ]
    expect(successorForRetiredModel(rows, 'global.anthropic.claude-haiku-4-5-20251001-v1:0')).toBe('haiku')
    expect(successorForRetiredModel(rows, 'global.anthropic.claude-haiku-5-5[1m]')).toBeNull()
  })

  it('takes one version listed twice (alias and full id) as one, and prefers the alias', () => {
    const alias: SessionModelCatalogEntry = { value: 'opus', resolvedModel: 'claude-opus-5-6[1m]', displayName: 'Opus 5.6' }
    const full: SessionModelCatalogEntry = { value: 'global.anthropic.claude-opus-5-6[1m]', displayName: 'Opus 5.6' }
    for (const rows of [[alias, full], [full, alias]]) {
      expect(successorForRetiredModel(rows, 'global.anthropic.claude-opus-5-5[1m]')).toBe('opus')
      expect(successorForRetiredModel(rows, 'global.anthropic.claude-opus-5-6[1m]')).toBeNull()
    }
    const alias200k = { ...alias, resolvedModel: 'claude-opus-5-6' }
    expect(successorForRetiredModel([alias200k, full], 'global.anthropic.claude-opus-5-5[1m]')).toBe(full.value)
    const older: SessionModelCatalogEntry = { value: 'global.anthropic.claude-opus-5-5[1m]', displayName: 'Opus 5.5' }
    expect(successorForRetiredModel([alias, full, older], 'global.anthropic.claude-opus-4-8[1m]')).toBeNull()
  })

  it('skips disabled rows', () => {
    const disabled: SessionModelCatalogEntry[] = [
      { value: 'global.anthropic.claude-fable-5-1[1m]', displayName: 'Fable', disabled: true },
    ]
    expect(successorForRetiredModel(disabled, 'global.anthropic.claude-fable-5[1m]')).toBeNull()
  })
})

describe('withoutOwnRows', () => {
  // The menu of a session started with the full Opus 5.5 id, on a host that offers 5.6 (2026-12-22).
  const HOST: SessionModelCatalogEntry[] = [
    { value: 'default', displayName: 'Default', resolvedModel: 'claude-opus-5-6' },
    { value: 'opus', displayName: 'Opus 5.6', resolvedModel: 'claude-opus-5-6' },
    { value: 'global.anthropic.claude-fable-5-2[1m]', displayName: 'Fable', resolvedModel: 'global.anthropic.claude-fable-5-2' },
    { value: 'gpt-6-luna', displayName: 'GPT-6 Luna', resolvedModel: 'gpt-6-luna' },
  ]
  const PINNED = 'global.anthropic.claude-opus-5-5[1m]'
  const OWN: SessionModelCatalogEntry = { value: PINNED, displayName: 'Opus 5.5', resolvedModel: 'global.anthropic.claude-opus-5-5' }

  it('drops the older version the session itself runs, so the session moves on at its next start', () => {
    expect(successorForRetiredModel([...HOST, OWN], PINNED)).toBeNull() // why: its own row read as an offer
    const rows = withoutOwnRows([...HOST, OWN], new Set([PINNED]), HOST)
    expect(rows).toEqual(HOST)
    expect(successorForRetiredModel(rows, PINNED)).toBe('opus')
  })

  it('never drops the newest version, whatever the host listed before: a session on it would move down', () => {
    const rows: SessionModelCatalogEntry[] = ['5-5', '5-10', '5'].map((v) => ({ value: `global.anthropic.claude-opus-${v}[1m]`, displayName: `Opus ${v}` }))
    const [old, latest, first] = rows as [SessionModelCatalogEntry, SessionModelCatalogEntry, SessionModelCatalogEntry]
    expect(withoutOwnRows([old, latest], new Set([latest.value]), [old])).toEqual([old, latest])
    expect(withoutOwnRows(rows, new Set(rows.map((r) => r.value)), [])).toEqual([latest])
    expect(withoutOwnRows([first, old], new Set([first.value]), [])).toEqual([old])
  })

  it('keeps what the host offers: a row listed before, another session\'s, an alias, the only version, another vendor', () => {
    const all = [...HOST, OWN]
    expect(withoutOwnRows(all, new Set([PINNED]), all)).toEqual(all)
    expect(withoutOwnRows(all, new Set(['opus']), [])).toEqual(all)
    expect(withoutOwnRows(HOST, new Set(HOST.map((r) => r.value)), [])).toEqual(HOST)
  })
})
