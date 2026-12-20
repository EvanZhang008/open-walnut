/**
 * Deleting or renaming a project moves the rows the task store holds in it, not the rows drawn.
 *
 * The write itself names only the project: the server moves its tasks (to the Inbox, or under the
 * new name) and tells the page. But the page also moves the rows locally at once (patchTasksLocal,
 * held until the write answers), and it picked them from the list on screen. That list waits while
 * the person types (useHeldWhileTyping.ts): the new name is typed in a box, and the Enter that
 * sends it, like a press on Delete, is handled before what waited is shown. So a task the server
 * had moved out of the project while he typed was still drawn in it, and was moved here: the
 * server never moved it, sends no update for it, and the row stood in the wrong project until the
 * next list read. On a refused write it was put back into the project it had already left. A task
 * the server had made in the project meanwhile was left under the old name until the server's own
 * rows came. No wrong write reaches the server.
 *
 * Two surfaces did it: the project pane's Delete (found 2026-12-18 by the scan of
 * tests/web/list-writes-registry.test.ts) and the project menus' Rename, Move into and Delete
 * (useProjectActions, found by review r3, which that scan could not see then).
 *
 * Each is mounted with real React; the store is a stand-in whose list on screen is older than the
 * list it holds.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { Task } from '@open-walnut/core'

const m = vi.hoisted(() => ({
  store: null as null | { tasks: unknown[]; liveTasks: () => unknown[]; patchTasksLocal: (patches: Record<string, unknown>, opts?: unknown) => () => void },
  patches: [] as Array<{ patches: Record<string, { project?: string }>; pending: boolean }>,
  deleteProject: (_name: string): Promise<void> => Promise.resolve(),
  renameProject: (_from: string, _to: string): Promise<void> => Promise.resolve(),
  typedName: null as string | null,
  alerts: [] as string[],
}))
vi.mock('@/contexts/TasksContext', () => ({ useTasksContextSafe: () => m.store, useTaskStoreLatest: () => () => m.store }))
vi.mock('@/hooks/useConfirm', () => ({
  useConfirm: () => async () => true,
  useAlert: () => async (a: { title: string; message: string }) => { m.alerts.push(`${a.title}: ${a.message}`) },
  usePrompt: () => async () => m.typedName,
}))
vi.mock('@/hooks/useIntegrations', () => ({ useIntegrations: () => [], getIntegrationMeta: () => undefined }))
vi.mock('@/hooks/useExperimental', () => ({ useExperimental: () => false }))
vi.mock('@/hooks/useProjectRegistry', () => ({
  useProjectEntry: (name: string) => ({ name, row: null }),
  patchProjectLocal: () => () => {},
  removeProjectLocal: () => () => {},
  renameProjectLocal: () => () => {},
}))
vi.mock('@/api/projects', () => ({
  fetchProjectDetail: async () => ({ metadata: {}, source: 'local', counts: { todo: 2, active: 0, done: 0 } }),
  saveProjectMetadata: async () => ({}),
  regenerateProjectSummary: async () => ({}),
  deleteProject: (name: string) => m.deleteProject(name),
  renameProject: (from: string, to: string) => m.renameProject(from, to),
}))
vi.mock('@/components/common/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('@/components/common/AgentText', () => ({ AgentText: () => null }))
vi.mock('@/components/common/Icons', () => ({ ICON_CLOSE: null, ICON_REFRESH: null }))
vi.mock('@/components/workspaces/ProjectScriptsDialog', () => ({ ProjectScriptsDialog: () => null, scriptRoles: () => [] }))
vi.mock('../../web/src/components/tasks/ProjectTrackingBlock', () => ({ ProjectTrackingBlock: () => null }))
vi.mock('../../web/src/components/tasks/ProjectLaunchDefaults', () => ({ ProjectLaunchDefaults: () => null }))
vi.mock('../../web/src/components/tasks/ProjectCodeSource', () => ({ ProjectCodeSource: () => null }))

const { ProjectDetailPane } = await import('../../web/src/components/tasks/ProjectDetailPane')
const { useProjectActions } = await import('../../web/src/hooks/useProjectActions')

const row = (id: string, project: string) => ({ id, title: id, phase: 'TODO', project }) as unknown as Task
/** The list on screen: three rows in Launch, as it was before the server wrote. */
const shown = [row('stays', 'Launch'), row('left', 'Launch'), row('other', 'Other')]
/** The list the store holds: `left` was moved to Other, `made` was made in Launch (in another case). */
const held = [row('stays', 'Launch'), row('left', 'Other'), row('made', 'launch'), row('other', 'Other')]

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

/** The project each row was written into, patch by patch: the ones held until the write answers (`pending`), or the ones after it. */
const projectsWritten = (pending: boolean) => m.patches.filter((p) => p.pending === pending)
  .map((p) => Object.fromEntries(Object.entries(p.patches).map(([id, patch]) => [id, patch.project])))

beforeEach(() => {
  m.patches.length = 0
  m.alerts.length = 0
  m.typedName = null
  m.deleteProject = () => Promise.resolve()
  m.renameProject = () => Promise.resolve()
  m.store = {
    tasks: shown,
    liveTasks: () => held,
    patchTasksLocal: (patches, opts) => { m.patches.push({ patches: patches as Record<string, { project?: string }>, pending: (opts as { pending?: boolean } | undefined)?.pending === true }); return () => {} },
  }
})

describe('the rows a project delete moves to the Inbox here, from the project pane', () => {
  let root: ReturnType<typeof createRoot> | undefined
  let host: HTMLElement
  const pressDelete = async () => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Delete Project')
    expect(button, 'the Delete Project button').toBeTruthy()
    await act(async () => { button!.dispatchEvent(new window.Event('click', { bubbles: true })) })
    await act(async () => { await Promise.resolve() })
  }

  beforeEach(async () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => { root!.render(createElement(ProjectDetailPane, { project: 'Launch', tasks: shown, onClose: () => {} })) })
  })
  afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host.remove() })

  it('are the rows the store holds in the project: one that left it meanwhile stays where it went, one made in it meanwhile goes too', async () => {
    await pressDelete()
    expect(projectsWritten(true)).toEqual([{ stays: 'Inbox', made: 'Inbox' }])
  })

  it('a refused delete puts each back in the project the store held it in, in its own spelling', async () => {
    m.deleteProject = () => Promise.reject(new Error('The plugin has no way to delete it'))
    await pressDelete()
    expect(projectsWritten(true)).toEqual([{ stays: 'Inbox', made: 'Inbox' }])
    expect(projectsWritten(false), 'the rows put back').toEqual([{ stays: 'Launch', made: 'launch' }])
    expect(host.textContent).toContain('The plugin has no way to delete it')
  })
})

// Review r3 R3-I1: a helper outside the component was handed the store and looped its `tasks`.
describe('the rows a project menu\'s rename, move into and delete move here', () => {
  let root: ReturnType<typeof createRoot> | undefined
  let actions: ReturnType<typeof useProjectActions>
  const Menu = () => { actions = useProjectActions(); return null }

  beforeEach(async () => {
    root = createRoot(document.createElement('div'))
    await act(async () => { root!.render(createElement(Menu)) })
  })
  afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined })

  it('a rename moves the rows the store holds in the project, under the name he typed', async () => {
    m.typedName = 'Liftoff'
    await act(async () => { await actions.rename('Launch') })
    expect(projectsWritten(true)).toEqual([{ stays: 'Liftoff', made: 'Liftoff' }])
    expect(projectsWritten(false), 'nothing to put back').toEqual([])
  })

  it('a refused rename puts each back in the project the store held it in, in its own spelling', async () => {
    m.typedName = 'Liftoff'
    m.renameProject = () => Promise.reject(new Error('That name is taken by a synced project'))
    await act(async () => { await actions.rename('Launch') })
    expect(projectsWritten(true)).toEqual([{ stays: 'Liftoff', made: 'Liftoff' }])
    expect(projectsWritten(false), 'the rows put back').toEqual([{ stays: 'Launch', made: 'launch' }])
    expect(m.alerts).toEqual(['Rename failed: That name is taken by a synced project'])
  })

  it('a move into another project is the same write', async () => {
    await act(async () => { await actions.mergeInto('Launch', 'Other') })
    expect(projectsWritten(true)).toEqual([{ stays: 'Other', made: 'Other' }])
  })

  it('a delete moves them to the Inbox, and a refused one puts them back', async () => {
    await act(async () => { await actions.remove('Launch') })
    expect(projectsWritten(true)).toEqual([{ stays: 'Inbox', made: 'Inbox' }])
    m.patches.length = 0
    m.deleteProject = () => Promise.reject(new Error('The plugin has no way to delete it'))
    await act(async () => { await actions.remove('Launch') })
    expect(projectsWritten(true)).toEqual([{ stays: 'Inbox', made: 'Inbox' }])
    expect(projectsWritten(false), 'the rows put back').toEqual([{ stays: 'Launch', made: 'launch' }])
  })
})
