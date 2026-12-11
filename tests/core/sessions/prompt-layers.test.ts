/**
 * The layers a person reads a session's start prompt by (src/core/sessions/prompt-layers.ts): every
 * registered prompt block is in exactly one layer; a prompt whose spawn recorded its layer boundaries
 * splits by them exactly; a prompt with no record of its own names only the blocks found word for
 * word, and every run between them is its own "Not matched" row, never given to a neighbour.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-prompt-layers'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'
import { WALNUT_HOME } from '../../../src/constants.js'
import {
  PROMPT_LAYERS, REGISTERED_BLOCK_IDS, joinedLayerSpans, layerOfBlock, promptLayerSpans, promptLayersRecord, promptStartOf, splitByMatch, splitByRecord,
} from '../../../src/core/sessions/prompt-layers.js'
import { joinCallerAndContext } from '../../../src/core/sessions/prompt-blocks.js'
import { composeInstructions } from '../../../src/core/sessions/session-context.js'
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js'
import { FIXTURE_TASKS, fixtureState, seedFixtureHome } from '../../helpers/prompt-size-fixture.js'

beforeAll(async () => {
  await seedFixtureHome(WALNUT_HOME)
})

const worker = () => composeInstructions(FIXTURE_TASKS.worker as never, fixtureState('worker'))
const sum = (layers: Array<{ chars: number }>) => layers.reduce((n, l) => n + l.chars, 0)

describe('prompt layers', () => {
  it('puts every registered block in exactly one layer', () => {
    const seen = PROMPT_LAYERS.flatMap((l) => l.blocks)
    expect(new Set(seen).size).toBe(seen.length)
    for (const id of REGISTERED_BLOCK_IDS) expect(layerOfBlock(id), `block ${id} has no layer`).toBeDefined()
    for (const id of seen) expect(REGISTERED_BLOCK_IDS, `layer names unknown block ${id}`).toContain(id)
  })

  it('splits a prompt by the boundaries its spawn recorded, exactly', () => {
    const c = worker()
    const stored = c.text()
    const layers = splitByRecord(stored, promptLayersRecord(stored, promptLayerSpans(c.blocks)))!
    expect(layers.map((l) => l.id)).toEqual(['opening', 'place', 'charter', 'user'])
    expect(sum(layers)).toBe(stored.length)
    const charter = layers.find((l) => l.id === 'charter')!
    expect(charter.text).toContain(TEAM_CHARTER_WORKER.trim().slice(0, 40))
    expect(charter.name).toBe('How we work')
  })

  it('records a caller\'s own prompt ahead of Walnut\'s as its own layer', () => {
    const c = worker()
    const caller = 'A plugin\'s own prompt.'
    const stored = joinCallerAndContext(caller, c.text())
    const spans = joinedLayerSpans(caller, promptLayerSpans(c.blocks), c.text().length)
    const layers = splitByRecord(stored, promptLayersRecord(stored, spans))!
    expect(layers[0]).toMatchObject({ id: 'caller' })
    expect(layers[0]!.text.startsWith(caller)).toBe(true)
    expect(sum(layers)).toBe(stored.length)
  })

  it('ignores a record that is not this prompt\'s (a refresh replaced the prompt without one)', () => {
    const c = worker()
    const stored = c.text()
    const record = promptLayersRecord(stored, promptLayerSpans(c.blocks))!
    expect(splitByRecord(`${stored} `, record)).toBeNull()
    // Same hash, spans that do not cover it end to end: not trusted either.
    expect(splitByRecord(stored, { ...record, spans: record.spans.slice(1) })).toBeNull()
  })

  it('without a record, names only the blocks found word for word; an older wording is its own row', () => {
    const c = worker()
    const today = c.text()
    const charter = c.blocks.find((b) => b.id === 'how-we-work')!.text
    const older = '## How we work\n\nAn older charter this session started with.\n\n'
    const stored = today.replace(charter, () => older)
    const layers = splitByMatch(stored, c.blocks)
    expect(layers.find((l) => l.id === 'charter')).toBeUndefined()
    const unmatched = layers.filter((l) => l.id.startsWith('unmatched-'))
    expect(unmatched).toHaveLength(1)
    expect(unmatched[0]!.name).toBe('Not matched (older wording)')
    expect(unmatched[0]!.text).toContain('An older charter')
    // Its neighbours keep only their own words.
    expect(layers.find((l) => l.id === 'place')!.text).not.toContain('An older charter')
    expect(layers.find((l) => l.id === 'user')!.text).not.toContain('An older charter')
    expect(sum(layers)).toBe(stored.length)
  })

  it('without a record, keeps two unmatched runs as two rows', () => {
    const c = worker()
    const today = c.text()
    const charter = c.blocks.find((b) => b.id === 'how-we-work')!.text
    const firstOpening = c.blocks.find((b) => b.text)!.text
    const stored = today.replace(firstOpening, () => 'An older opening.\n\n').replace(charter, () => 'An older charter.\n\n')
    const unmatched = splitByMatch(stored, c.blocks).filter((l) => l.id.startsWith('unmatched-'))
    expect(unmatched.map((l) => l.id)).toEqual(['unmatched-1', 'unmatched-2'])
  })

  it('without a record, still tells a caller\'s own prompt by the separator', () => {
    const c = worker()
    const stored = joinCallerAndContext('A plugin\'s own prompt.', c.text())
    const layers = splitByMatch(stored, c.blocks)
    expect(layers[0]).toMatchObject({ id: 'caller' })
    expect(layers[0]!.text).toContain('A plugin\'s own prompt.')
    expect(layers.some((l) => l.id.startsWith('unmatched-'))).toBe(false)
    expect(sum(layers)).toBe(stored.length)
  })

  it('names which start stored the prompt and when, only while the record is this prompt\'s', () => {
    const c = worker()
    const stored = c.text()
    const at = Date.parse('2026-12-11T10:02:00Z')
    expect(promptStartOf(stored, promptLayersRecord(stored, promptLayerSpans(c.blocks), 'launch', at))).toEqual({ by: 'launch', at: '2026-12-11T10:02:00.000Z' })
    // A restart that rebuilt it keeps no spans: its time is named, its parts matched word for word.
    const restart = promptLayersRecord(stored, undefined, 'restart', at)!
    expect(promptStartOf(stored, restart)).toEqual({ by: 'restart', at: '2026-12-11T10:02:00.000Z' })
    expect(splitByRecord(stored, restart)).toBeNull()
    // Another prompt's record, or a record from before Walnut kept the start: nothing claimed.
    expect(promptStartOf(`${stored} `, restart)).toBeNull()
    expect(promptStartOf(stored, { promptHash: restart.promptHash, spans: [] })).toEqual({})
  })

  it('reads a prompt with no blocks to match as one unmatched row', () => {
    expect(splitByMatch('Some prompt.', [])).toEqual([expect.objectContaining({ id: 'unmatched-1', chars: 12 })])
  })
})
