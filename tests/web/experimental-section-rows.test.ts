/**
 * Settings, Experimental lists Threads as ONE row, the switch named Threads, never one of its parts
 * (2026-12-19, the owner: "keep the setting easy ... open thread or not"). The page is drawn as it
 * is (server render of the real section) with Threads on and off: a part of Threads (needsThreads,
 * brief_off and ack_means_known included) that comes back as a row fails here. On, the parts are
 * one set (THREADS_PART_VALUES); a choice saved in config.yaml still wins.
 */
import { describe, expect, it } from 'vitest'
import { createElement as h } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { EXPERIMENTAL_FEATURES, experimentalEnabled, needsThreads, type Config } from '../../src/core/types.js'
import { THREADS_PART_VALUES } from '../../src/core/experimental.js'
import { ExperimentalSection, SETTINGS_EXPERIMENTS } from '../../web/src/components/settings/sections/ExperimentalSection'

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
    expect(experimentalEnabled({ threads: true }, 'threads_compact')).toBe(THREADS_PART_VALUES.threads_compact)
    expect(experimentalEnabled({ threads: false, threads_compact: true }, 'threads_compact')).toBe(false)
  })

  it('the Threads row says what it is in one line and, while the page reads Threads on, that its parts are set in config.yaml; Every experiment on never names them', () => {
    // This run's page reads Threads on (WALNUT_EXPERIMENTS_ON=threads, useExperimental.ts lastRead).
    const html = draw({ threads: true, chat_hidden_parts: false })
    expect(html).toContain('Early preview: your requests as cards, one per subject. Off: a plain chat, and your threads are kept.')
    expect(html).toContain('data-testid="experimental-threads-parts"')
    expect(html).toContain('The parts of Threads have no switch here: each can still be set in config.yaml.')
    const every = html.slice(html.indexOf('Every experiment on'), html.indexOf('id="experimental-every_experiment"'))
    expect(every).not.toMatch(/thread/i)
  })
})
