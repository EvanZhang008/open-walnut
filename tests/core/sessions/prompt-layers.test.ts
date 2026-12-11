/**
 * The layers a person reads a session's start prompt by (src/core/sessions/prompt-layers.ts): every
 * registered prompt block is in exactly one layer, and a stored prompt splits by today's builder
 * into layers that hold every character of it, an older wording marked changed.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-prompt-layers'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'
import { WALNUT_HOME } from '../../../src/constants.js'
import { PROMPT_LAYERS, REGISTERED_BLOCK_IDS, layerOfBlock, splitIntoLayers } from '../../../src/core/sessions/prompt-layers.js'
import { composeInstructions } from '../../../src/core/sessions/session-context.js'
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js'
import { FIXTURE_TASKS, fixtureState, seedFixtureHome } from '../../helpers/prompt-size-fixture.js'

beforeAll(async () => {
  await seedFixtureHome(WALNUT_HOME)
})

const worker = () => composeInstructions(FIXTURE_TASKS.worker as never, fixtureState('worker'))

describe('prompt layers', () => {
  it('puts every registered block in exactly one layer', () => {
    const seen = PROMPT_LAYERS.flatMap((l) => l.blocks)
    expect(new Set(seen).size).toBe(seen.length)
    for (const id of REGISTERED_BLOCK_IDS) expect(layerOfBlock(id), `block ${id} has no layer`).toBeDefined()
    for (const id of seen) expect(REGISTERED_BLOCK_IDS, `layer names unknown block ${id}`).toContain(id)
  })

  it('splits a worker prompt into its layers, every character in one', () => {
    const c = worker()
    const stored = c.text()
    const layers = splitIntoLayers(stored, c.blocks)
    expect(layers.map((l) => l.id)).toEqual(['opening', 'place', 'charter', 'user'])
    expect(layers.reduce((n, l) => n + l.chars, 0)).toBe(stored.length)
    expect(layers.every((l) => !l.changed)).toBe(true)
    const charter = layers.find((l) => l.id === 'charter')!
    expect(charter.text).toContain(TEAM_CHARTER_WORKER.trim().slice(0, 40))
    expect(charter.name).toBe('How we work')
  })

  it('names an older wording of a block by the block, marked changed', () => {
    const c = worker()
    const today = c.text()
    const charter = c.blocks.find((b) => b.id === 'how-we-work')!.text
    const older = '## How we work\n\nAn older charter this session started with.\n\n'
    const stored = today.replace(charter, () => older)
    const layers = splitIntoLayers(stored, c.blocks)
    const got = layers.find((l) => l.id === 'charter')!
    expect(got.changed).toBe(true)
    expect(got.text).toContain('An older charter')
    expect(layers.reduce((n, l) => n + l.chars, 0)).toBe(stored.length)
  })

  it('keeps text no block accounts for in its own row', () => {
    const c = worker()
    const stored = `A plugin's own prompt.\n\n---\n\n## Task Context\n\n${c.text()}`
    const layers = splitIntoLayers(stored, c.blocks)
    expect(layers[0]).toMatchObject({ id: 'other' })
    expect(layers[0]!.text).toContain("A plugin's own prompt.")
    expect(layers.reduce((n, l) => n + l.chars, 0)).toBe(stored.length)
  })

  it('reads a prompt with no blocks to match as one row', () => {
    expect(splitIntoLayers('Some prompt.', [])).toEqual([expect.objectContaining({ id: 'other', chars: 12 })])
  })
})
