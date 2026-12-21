/**
 * A name shown by a surface that had no label reader is drawn again when it changes.
 *
 * A component is told of a name's change when it read that name through its own reader
 * (hooks/useEntityLabels.ts useLabelReader). The scan of tests/web/entity-label-read-scope-guard.test.ts
 * lists the units that read outside any reader; a few of them showed a name and were told by
 * nobody, so the name stayed as it read when the unit was last drawn. Each is held here as it was
 * given a reader, with the app's own component mounted by real React: the name changes, and the
 * place shows the new one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'

// The document before the app's modules: the sanitizer is made as markdown.ts loads.
installPanelDom()
const { act, createElement } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const labels = await import('@/stores/entity-label-store')
const { ChatMessage } = await import('@/components/chat/ChatMessage')

type Root = ReturnType<typeof createRoot>

const TASK = 'garden07-0a07'
const AT = '2026-09-18T09:30:00.000Z'

let host: HTMLElement
let root: Root | null = null

const mount = async (...rows: unknown[]) => { await act(async () => { root!.render(createElement(MemoryRouter, null, ...(rows as never[]))) }) }
/** The words of the one element `selector` finds (a paragraph ends in a line break). */
const words = (selector: string) => host.querySelector(selector)?.textContent?.trim() ?? null

beforeEach(() => {
  labels.resetEntityLabelsForTesting()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  labels.resetEntityLabelsForTesting()
  document.body.innerHTML = ''
})

/** A compaction row: its first line is the model's, and may name a task. */
const compaction = (firstLine: string) => createElement(ChatMessage, { role: 'assistant', content: `${firstLine}\nWhat was said before.`, timestamp: AT, source: 'compaction' })

describe('a name shown where no reader stood is drawn again when it changes', () => {
  it('the first line of a compaction row: the task it names is renamed', async () => {
    labels.syncTasks([{ id: TASK, title: 'Net the brassicas' }])
    await mount(compaction(`Compacted while on <task-ref id="${TASK}"/>`))
    expect(words('.chat-compaction-divider-text')).toBe('Compacted while on Net the brassicas')

    await act(async () => { labels.syncTasks([{ id: TASK, title: 'Net the brassicas and the kale' }]) })
    expect(words('.chat-compaction-divider-text')).toBe('Compacted while on Net the brassicas and the kale')
  })

  it('the first line of a compaction row drawn before the task list has come: the list names its task', async () => {
    await mount(compaction(`Compacted while on <task-ref id="${TASK}" label="the old bed"/>`))
    expect(words('.chat-compaction-divider-text')).toBe('Compacted while on the old bed')

    await act(async () => { labels.syncTasks([{ id: TASK, title: 'Net the brassicas' }]) })
    expect(words('.chat-compaction-divider-text')).toBe('Compacted while on Net the brassicas')
  })
})
