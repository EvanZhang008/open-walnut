/**
 * A folder's or a project's menu pins, and sets a field on, the rows the task store holds in it,
 * not the rows drawn.
 *
 * The menu's rows are worked out when it opens (useBulkTaskSettings.rows): which tasks are in the
 * folder or project, and the ids a pick is then sent with (focusBar.setTierBulk, the store's
 * batchSetPluginField). They were taken from the list on screen. That list waits while the person
 * types (useHeldWhileTyping.ts), and the press that opens the menu is handled before what waited
 * is shown. So a task the server had moved out of the project while he typed was still pinned
 * with the others, and one the server had made in it was left out, though it stood in the project
 * a frame later. Found by review r3 (R3-I1): the scan of tests/web/list-writes-registry.test.ts
 * could not see a plain function inside a hook then.
 *
 * The hook is mounted with real React; the store is a stand-in whose list on screen is older than
 * the list it holds.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { Task } from '@open-walnut/core'

const m = vi.hoisted(() => ({
  store: null as null | Record<string, unknown>,
  pinned: [] as Array<{ ids: string[]; tier: string | null }>,
  opened: [] as Array<{ ids: string[] }>,
}))
vi.mock('@/contexts/TasksContext', () => ({ useTasksContextWhile: (shown: boolean) => (shown ? m.store : null), useTaskStoreLatest: () => () => m.store }))
vi.mock('@/contexts/FocusBarContext', () => ({
  useFocusBarContextWhile: (shown: boolean) => !shown ? null : ({ tierOf: () => null, customTiers: [], setTierBulk: async (ids: string[], tier: string | null) => { m.pinned.push({ ids, tier }) } }),
}))
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/hooks/useTasks', () => ({ folderSubtreeIds: (id: string) => new Set([id]) }))
vi.mock('@/api/focus', () => ({ isRetiredTier: () => false }))
vi.mock('../../web/src/components/common/Icons', () => ({ ICON_TIER_CUSTOM: null }))
vi.mock('../../web/src/components/tasks/TaskKebabMenu', () => ({ TIER_COLORS: { focus: 'red' }, TIER_OPTIONS: [{ value: 'focus', label: 'Focus', icon: null }] }))
vi.mock('../../web/src/components/tasks/PluginFieldPicker', () => ({
  PluginFieldFlyout: () => null,
  readPluginFieldValue: () => undefined,
  usePluginTaskFields: () => [{ pluginId: 'made-up', key: 'sprint', label: 'Sprint' }],
}))
vi.mock('../../web/src/components/tasks/CursorFlyout', () => ({
  useCursorFlyout: () => ({ state: null, noTrigger: { current: null }, close: () => {}, open: (payload: { ids: string[] }) => { m.opened.push(payload) } }),
}))

const { useBulkTaskSettings } = await import('../../web/src/components/tasks/BulkTaskSettings')

const row = (id: string, project: string, group_id?: string) => ({ id, title: id, phase: 'TODO', status: 'todo', project, group_id }) as unknown as Task
/** The list on screen, as it was before the server wrote. */
const shown = [row('stays', 'Launch', 'folder-1'), row('left', 'Launch', 'folder-1'), row('other', 'Other')]
/** The list the store holds: `left` was moved to Other and out of the folder, `made` was made in Launch, in the folder. */
const held = [row('stays', 'Launch', 'folder-1'), row('left', 'Other'), row('made', 'Launch', 'folder-1'), row('other', 'Other')]

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

describe('the rows a folder\'s or a project\'s menu acts on', () => {
  let root: ReturnType<typeof createRoot> | undefined
  let settings: ReturnType<typeof useBulkTaskSettings>
  const Menu = () => { settings = useBulkTaskSettings(true); return null }
  const at = { x: 0, y: 0 }

  beforeEach(async () => {
    m.pinned.length = 0
    m.opened.length = 0
    m.store = { tasks: shown, liveTasks: () => held, folderMeta: {}, batchSetPluginField: async () => {} }
    root = createRoot(document.createElement('div'))
    await act(async () => { root!.render(createElement(Menu)) })
  })
  afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined })

  for (const [what, scope] of [['a project', { kind: 'project', project: 'Launch' }], ['a folder', { kind: 'folder', groupId: 'folder-1' }]] as const) {
    it(`${what}: a pin is sent for the rows the store holds in it, one made there meanwhile among them and one that left it not`, async () => {
      const { pinned } = settings.rows(scope, at)
      expect(pinned.map((item) => item.title)).toEqual(['Pin the 2 open tasks to Focus'])
      await act(async () => { pinned[0]!.onSelect?.() })
      expect(m.pinned).toEqual([{ ids: ['stays', 'made'], tier: 'focus' }])
    })

    it(`${what}: a field's picker opens for the same rows`, () => {
      const { fields } = settings.rows(scope, at)
      fields[0]!.onSelect?.()
      expect(m.opened.map((o) => o.ids)).toEqual([['stays', 'made']])
    })
  }
})
