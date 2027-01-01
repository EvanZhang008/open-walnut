/**
 * Settings, Experimental lists Threads as ONE row, the switch named Threads, never one of its parts
 * (decided 2026-12-19, so that Threads is a single on/off choice). The page is drawn as it
 * is (server render of the real section) with Threads on and off: a part of Threads (needsThreads,
 * brief_off and ack_means_known included) that comes back as a row fails here. On, the parts are
 * one set (`inThreadsSet` in the registry); a choice saved in config.yaml still wins.
 */
import { describe, expect, it, vi } from 'vitest'
import { createElement as h } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { EXPERIMENTAL_FEATURES, experimentalEnabled, needsThreads, type Config } from '../../src/core/types.js'
import { EXPERIMENTAL_ROWS, ExperimentalSection, SETTINGS_EXPERIMENTS } from '../../web/src/components/settings/sections/ExperimentalSection'
import { SettingsRowFilterNote, SettingsRowFilterProvider } from '../../web/src/components/settings/settings-row-filter'

// The switches under Hidden parts read a browser preference; drawn on the server the first reads
// on (the one under it is drawn only then) and the second off.
vi.mock('@/hooks/useHiddenPartsEngine', () => ({ useHiddenPartsEngine: () => true, setHiddenPartsEngine: () => {} }))
vi.mock('@/hooks/useHiddenPartsUnseen', () => ({ useHiddenPartsUnseen: () => false, setHiddenPartsUnseen: () => {} }))

const draw = (experimental: Record<string, boolean>): string =>
  renderToStaticMarkup(h(ExperimentalSection, { config: { experimental } as unknown as Config, onSave: async () => {} }))
const rowIds = (html: string): string[] => [...html.matchAll(/id="experimental-([a-z0-9_]+)"/g)].map((m) => m[1])
const parts = EXPERIMENTAL_FEATURES.map((f) => f.id).filter(needsThreads)

describe('Settings, Experimental: Threads is one switch', () => {
  it('the parts of Threads are many, brief_off and ack_means_known among them (the guard has something to hold)', () => {
    expect(parts.length).toBeGreaterThan(20)
    expect(parts).toEqual(expect.arrayContaining(['brief_off', 'ack_means_known', 'task_threads']))
  })

  it('the list it draws from holds no part of Threads, and every other experiment', () => {
    expect(SETTINGS_EXPERIMENTS.map((f) => f.id).filter(needsThreads)).toEqual([])
    expect(SETTINGS_EXPERIMENTS.map((f) => f.id)).toEqual(EXPERIMENTAL_FEATURES.map((f) => f.id).filter((id) => !needsThreads(id)))
    expect(SETTINGS_EXPERIMENTS.map((f) => f.id)).toContain('threads')
  })

  it.each([
    ['Threads on', { threads: true, chat_hidden_parts: false }],
    ['Threads off', { threads: false, chat_hidden_parts: false }],
    ['Every experiment on', { every_experiment: true, chat_hidden_parts: false }],
    ['a part stored on by hand', { task_threads: true, brief_off: true, chat_hidden_parts: false }],
  ] as const)('%s: one Threads row, no row of its parts, every other experiment listed', (_name, flags) => {
    const ids = rowIds(draw(flags))
    expect(ids.filter((id) => id === 'threads')).toHaveLength(1)
    expect(ids.filter(needsThreads)).toEqual([])
    for (const { id } of SETTINGS_EXPERIMENTS) expect(ids, id).toContain(id)
  })

  it('a hidden part still reads its saved choice, a part that keeps its own switch included; with none, the one set (tests/core/threads-part-values.test.ts)', () => {
    expect(experimentalEnabled({ threads: true, task_threads: false }, 'task_threads')).toBe(false)
    expect(experimentalEnabled({ threads: true, threads_compact: false }, 'threads_compact')).toBe(false)
    expect(experimentalEnabled({ threads: true, threads_compact: true }, 'threads_compact')).toBe(true)
    expect(experimentalEnabled({ threads: true }, 'threads_compact')).toBe(true)
    expect(experimentalEnabled({ threads: false, threads_compact: true }, 'threads_compact')).toBe(false)
  })

  it('the Threads row says what it is in one line and, while its switch reads on, that its parts are set in config.yaml; Every experiment on never names them', () => {
    // The line reads the same config as the switch beside it: off, no line.
    expect(draw({ threads: false, chat_hidden_parts: false })).not.toContain('experimental-threads-parts')
    const html = draw({ threads: true, chat_hidden_parts: false })
    expect(html).toContain('Early preview: your requests as cards, one per subject. Off: a plain chat, and your threads are kept.')
    expect(html).toContain('data-testid="experimental-threads-parts"')
    expect(html).toContain('The parts of Threads have no switch here: each can still be set in config.yaml.')
    const every = html.slice(html.indexOf('Every experiment on'), html.indexOf('id="experimental-every_experiment"'))
    expect(every).not.toMatch(/thread/i)
  })

  it('Find a setting indexes every switch the page draws, by its label, and each entry lands on a drawn switch', () => {
    // Every switch drawn, the conditional ones under Hidden parts included: a row added by hand fails here.
    const html = draw({ every_experiment: true, threads: true, chat_hidden_parts: true })
    const switches = [...html.matchAll(/<button id="([^"]+)" type="button" role="switch"/g)].map((m) => m[1])
    expect(switches).toContain('hidden-parts-engine')
    expect(switches).toContain('hidden-parts-unseen')
    expect(switches.length).toBe(SETTINGS_EXPERIMENTS.length + 3)
    const anchors = new Set(EXPERIMENTAL_ROWS.map((r) => r.anchor))
    for (const id of switches) {
      // A sub-row comes and goes with its parent: its entry lands on the experiment's switch.
      const landsOn = id === 'hidden-parts-engine' || id === 'hidden-parts-unseen' ? 'experimental-chat_hidden_parts' : id
      expect(anchors, id).toContain(landsOn)
    }
    for (const anchor of anchors) expect(switches, anchor).toContain(anchor)
    // One entry per switch, each with the label the row shows.
    expect(EXPERIMENTAL_ROWS).toHaveLength(switches.length)
    const text = html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
    for (const { rowLabel } of EXPERIMENTAL_ROWS) expect(text, rowLabel).toContain(rowLabel)
  })

  describe('while Find a setting names rows here, only those are drawn', () => {
    // The page's Find a setting entry, its name and the rows it indexes (corePaneFilterEntry).
    const entry = { key: 'experimental', kind: 'pane' as const, label: 'Experimental', rows: EXPERIMENTAL_ROWS }
    const drawFound = (query: string, experimental: Record<string, boolean>) => renderToStaticMarkup(
      h(SettingsRowFilterProvider, { value: { query, entry, clear: () => {} } },
        h(ExperimentalSection, { config: { experimental } as unknown as Config, onSave: async () => {} })))
    const switchIds = (html: string) => [...html.matchAll(/<button id="([^"]+)" type="button" role="switch"/g)].map((m) => m[1])
    const off = { threads: true, chat_hidden_parts: false }

    it('"thread": the switches about threads alone, and a line counting the rest with a way to clear', () => {
      const html = drawFound('thread', off)
      expect(switchIds(html)).toEqual(expect.arrayContaining(['experimental-threads', 'experimental-artifacts_shown']))
      expect(switchIds(html)).toHaveLength(2)
      // Every switch but those two: the other experiments and Every experiment on.
      expect(html).toContain(`${SETTINGS_EXPERIMENTS.length - 1} more settings hidden by the search.`)
      expect(html).toContain('data-testid="settings-row-filter-clear"')
      expect(html).toContain('>Clear search<')
      // The builders group lost its one row, so it is not drawn.
      expect(html).not.toContain('For people who build or test Walnut')
    })

    it('a query naming only Every experiment on draws its group and no empty box of experiments', () => {
      const html = drawFound('every experiment', off)
      expect(switchIds(html)).toEqual(['experimental-every_experiment'])
      expect(html.match(/class="settings-group settings-subcard"/g)).toHaveLength(1)
      expect(html).toContain(`${SETTINGS_EXPERIMENTS.length} more settings hidden by the search.`)
    })

    it.each([["engine's own"], ['hidden parts'], ['model does not see']])('%j: the switches under Hidden parts and the row they sit under, the rest counted', (query) => {
      const html = drawFound(query, { threads: true, chat_hidden_parts: true })
      expect(switchIds(html)).toEqual(['experimental-chat_hidden_parts', 'hidden-parts-engine', 'hidden-parts-unseen'])
      // Drawn: Every experiment on, each experiment, the two sub-rows; three are left.
      expect(html).toContain(`${SETTINGS_EXPERIMENTS.length} more settings hidden by the search.`)
    })

    it('the line counts in words: "1 more setting", and none when nothing is left out', () => {
      expect(renderToStaticMarkup(h(SettingsRowFilterNote, { hidden: 1, onClear: () => {} }))).toContain('1 more setting hidden by the search.')
      expect(renderToStaticMarkup(h(SettingsRowFilterNote, { hidden: 0, onClear: () => {} }))).toBe('')
    })

    it.each([['', 'empty'], ['   ', 'blank'], ['zzzq', 'naming no row'], ['experimental', 'naming the pane'], ['exper', 'on the way to the pane']])('a query %j (%s) draws every switch and no line', (query) => {
      const html = drawFound(query, off)
      expect(switchIds(html)).toHaveLength(SETTINGS_EXPERIMENTS.length + 1)
      expect(html).not.toContain('settings-row-filter-note')
    })
  })
  it('draws one titled box per category, each switch once and in its own box', () => {
    const html = draw({ threads: true, chat_hidden_parts: false })
    const boxes = [...html.matchAll(/data-testid="experimental-category-([a-z]+)"/g)].map((m) => m[1])
    expect(boxes).not.toContain('more')
    expect(boxes.length).toBeGreaterThanOrEqual(8)
    const ids = rowIds(html).filter((id) => id !== 'every_experiment' && id !== 'builders')
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBe(SETTINGS_EXPERIMENTS.length)
    // A switch sits after its own box's heading and before the next box starts.
    const at = (testid: string) => html.indexOf(`data-testid="experimental-category-${testid}"`)
    const voice = html.slice(at('voice'), at('agents'))
    expect(voice).toContain('id="experimental-voice_conversation"')
    expect(voice).not.toContain('id="experimental-chat_save_for_later"')
  })
})
