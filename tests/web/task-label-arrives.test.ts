/**
 * A component that names a task by its id gets the task's name, whenever it arrives
 * (2026-12-10: a reply card in a session read "Reply from pw-task-001" for good in 4 of
 * 6 runs of tests/e2e/browser/session-quiet-fold-merge.spec.ts).
 *
 * The class: a React surface holding a task id (the sender of a reply card, a pill of
 * a sent message, a letter's origin) reads the label store through useTaskLabel. The
 * store tells its listeners about a task only when some reader OBSERVED that id (the
 * render-storm gate), and the hook read without observing: a pill drawn before the task
 * list loaded showed the raw id until something unrelated happened to redraw it. A task
 * outside the loaded list (a completed one older than the window) was never looked up
 * at all. The hook now claims the id when it subscribes: the list's arrival redraws it,
 * and an id the list does not hold is looked up through the batched fetcher.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { useTaskLabel } = await import('@/hooks/useEntityLabels')
const { resetEntityLabelsForTesting, setTaskLabelFetcher, syncTasks } = await import('@/stores/entity-label-store')

function Pill({ id }: { id: string }) {
  const label = useTaskLabel(id)
  return createElement('span', { 'data-task-id': id }, label?.title ?? id)
}

let host: HTMLElement
let root: Root | null = null
const shown = () => host.textContent

async function draw(id: string) {
  await act(async () => { root!.render(createElement(Pill, { id })) })
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers()
  resetEntityLabelsForTesting()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  resetEntityLabelsForTesting()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('a task named by its id', () => {
  it('drawn before the task list loads, gets the name when the list arrives', async () => {
    await draw('pw-task-001')
    expect(shown()).toBe('pw-task-001')
    await act(async () => { syncTasks([{ id: 'pw-task-001', title: 'Watering schedule' }]) })
    expect(shown()).toBe('Watering schedule')
  })

  it('renamed in the list while drawn, shows the new name', async () => {
    syncTasks([{ id: 'mvgarden-0a1b', title: 'Plant the basil' }])
    await draw('mvgarden-0a1b')
    expect(shown()).toBe('Plant the basil')
    await act(async () => { syncTasks([{ id: 'mvgarden-0a1b', title: 'Plant the basil and thyme' }]) })
    expect(shown()).toBe('Plant the basil and thyme')
  })

  it('outside the loaded list, gets the name from the lookup', async () => {
    const fetcher = vi.fn(async (tokens: string[]) => tokens.map((token) => (
      token === 'mvshed00-9c9c' ? { token, task: { id: token, title: 'Fix the shed roof', project: 'Garden' } } : { token }
    )))
    setTaskLabelFetcher(fetcher)
    syncTasks([{ id: 'mvgarden-0a1b', title: 'Plant the basil' }])
    await draw('mvshed00-9c9c')
    expect(shown()).toBe('mvshed00-9c9c')
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(fetcher).toHaveBeenCalledWith(['mvshed00-9c9c'])
    expect(shown()).toBe('Fix the shed roof')
  })

  it('drawn before the lookup is ready, is looked up once it is', async () => {
    // A pill in the TasksProvider's first commit subscribes before the provider's effect
    // registers the fetcher.
    await draw('mvshed00-9c9c')
    const fetcher = vi.fn(async (tokens: string[]) => tokens.map((token) => (
      token === 'mvshed00-9c9c' ? { token, task: { id: token, title: 'Fix the shed roof', project: 'Garden' } } : { token }
    )))
    setTaskLabelFetcher(fetcher)
    syncTasks([{ id: 'mvgarden-0a1b', title: 'Plant the basil' }])
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(fetcher).toHaveBeenCalledWith(['mvshed00-9c9c'])
    expect(shown()).toBe('Fix the shed roof')
  })

  it('in the list, is never looked up', async () => {
    const fetcher = vi.fn(async (tokens: string[]) => tokens.map((token) => ({ token })))
    setTaskLabelFetcher(fetcher)
    await draw('mvgarden-0a1b')
    await act(async () => { syncTasks([{ id: 'mvgarden-0a1b', title: 'Plant the basil' }]) })
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(fetcher).not.toHaveBeenCalled()
    expect(shown()).toBe('Plant the basil')
  })
})

describe('every surface reads a task label by id through useTaskLabel', () => {
  it('no component reads the store without claiming the id', () => {
    const webSrc = join(__dirname, '../../web/src')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.tsx?$/.test(name)) files.push(p)
      }
    }
    walk(webSrc)
    const allowed = new Set(['stores/entity-label-store.ts', 'hooks/useEntityLabels.ts'])
    const readers = files
      .filter((f) => !allowed.has(relative(webSrc, f)))
      .filter((f) => /\bpeekTaskLabel\b/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(webSrc, f))
    // peekTaskLabel claims nothing: a component reading it directly shows the raw id until
    // something unrelated redraws it. Read useTaskLabel instead.
    expect(readers).toEqual([])
  })
})
