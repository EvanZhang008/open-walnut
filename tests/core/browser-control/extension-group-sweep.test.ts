/**
 * Task groups never pile up (packages/browser-extension/src/agent-group-sweep.ts). 2026-11-29, the
 * user: "can we make sure the tag is cleaned after used? have some kind of ttl? ... or if not even
 * opened let's close them clean them"; his Chrome held 93 saved groups Walnut and the retired relay
 * had left (Chrome saves a group that closes while it still has tabs, and no extension can reach it
 * after). Covered:
 *   - a `walnut-<task>` group no agent holds a tab of ends after SWEEP_GRACE_MS: every tab leaves
 *     it and stays open (tabs close on their own clocks, out of their group first: closeTab);
 *   - the clock survives a background that slept between alarms (storage.session);
 *   - closeTab ends only a Walnut group, never one of the person's;
 *   - a group with a held tab is never touched, and its clock starts again once one is held;
 *   - a task group in the person's own window ends the same way;
 *   - the retired relay's orange `Walnut` groups are ungrouped at once, nothing closed;
 *   - a group the person made (any other title, or `Walnut` in another colour) is never touched;
 *   - a grouping queued before the person took the tab (Stop) never puts it in the group;
 *   - a tab the person takes leaves its task's group in the agent window.
 */
import { beforeEach, describe, expect, it } from 'vitest'

const ev = () => ({ addListener() {}, removeListener() {} })
type T = { id: number; windowId: number; active?: boolean; groupId?: number; url?: string; mutedInfo?: { muted?: boolean } }
type G = { id: number; windowId: number; title?: string; color?: string; collapsed?: boolean }
const fake = {
  session: {} as Record<string, unknown>,
  tabs: new Map<number, T>(),
  groups: new Map<number, G>(),
  log: [] as string[],
  focused: new Set<number>(),
}
;(globalThis as any).chrome = {
  runtime: { id: 'test', getURL: (p: string) => `chrome-extension://walnut/${p}`, onMessage: ev() },
  storage: {
    session: { get: async (k: string) => ({ [k]: fake.session[k] }), set: async (o: Record<string, unknown>) => { Object.assign(fake.session, o) }, remove: async (k: string | string[]) => { for (const x of [k].flat()) delete fake.session[x] } },
    local: { get: async () => ({}), set: async () => {} },
  },
  tabs: {
    onRemoved: ev(), onUpdated: ev(),
    get: async (id: number) => { const t = fake.tabs.get(id); if (!t) throw new Error('No tab'); return { ...t } },
    query: async (o: { groupId?: number; windowId?: number }) => [...fake.tabs.values()].filter((t) => (o.groupId === undefined || t.groupId === o.groupId) && (o.windowId === undefined || t.windowId === o.windowId)).map((t) => ({ ...t })),
    remove: async (id: number) => { fake.log.push(`close ${id}`); fake.tabs.delete(id) },
    ungroup: async (ids: number | number[]) => { for (const id of [ids].flat()) { fake.log.push(`ungroup ${id}`); fake.tabs.get(id)!.groupId = -1 } },
  },
  tabGroups: {
    get: async (id: number) => { const g = fake.groups.get(id); if (!g) throw new Error('No group'); return { ...g } },
    query: async () => [...fake.groups.values()].filter((g) => [...fake.tabs.values()].some((t) => t.groupId === g.id)).map((g) => ({ ...g })),
  },
  windows: { get: async (id: number) => ({ id, focused: fake.focused.has(id) }), onRemoved: ev() },
}

const { sweepGroups, SWEEP_GRACE_MS } = await import('../../../packages/browser-extension/src/agent-group-sweep')
const { groupAgentTab, GROUP_COLOR } = await import('../../../packages/browser-extension/src/agent-groups')
const { forgetAgentMade } = await import('../../../packages/browser-extension/src/agent-tidy')

const AGENT_WIN = 3
const PERSON_WIN = 5
let held = new Set<number>()

const api = () => (globalThis as any).chrome
const deps = () => ({ held: async (id: number) => held.has(id) })
const tab = (id: number, windowId: number, groupId: number, extra: Partial<T> = {}) => fake.tabs.set(id, { id, windowId, groupId, ...extra })
const group = (id: number, windowId: number, title: string, color = GROUP_COLOR) => fake.groups.set(id, { id, windowId, title, color })

beforeEach(() => {
  fake.session = { agentWindow: AGENT_WIN, agentTabs: {} }
  fake.tabs = new Map()
  fake.groups = new Map()
  fake.log = []
  fake.focused = new Set()
  held = new Set()
})

describe('task groups end once no agent holds them', () => {
  it('after the grace every tab leaves the group and stays open: the sweep never closes a tab', async () => {
    group(100, AGENT_WIN, 'walnut-ios-share')
    tab(10, AGENT_WIN, 100, { mutedInfo: { muted: true } })
    tab(11, AGENT_WIN, 100)
    const t0 = 1_000_000
    expect((await sweepGroups(api(), deps(), t0)).ended).toEqual([])
    expect((await sweepGroups(api(), deps(), t0 + SWEEP_GRACE_MS - 1)).ended).toEqual([])
    expect(fake.log).toEqual([])
    expect(await sweepGroups(api(), deps(), t0 + SWEEP_GRACE_MS)).toEqual({ ended: [100], ungrouped: [10, 11], refused: [] })
    expect(fake.log).toEqual(['ungroup 10', 'ungroup 11'])
    expect([...fake.tabs.keys()]).toEqual([10, 11])
  })

  it('the clock is kept in storage.session (a background that slept between alarms keeps it), and only for groups still waiting', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100)
    await sweepGroups(api(), deps(), 5_000)
    expect(fake.session.agentGroupFree).toEqual({ 100: 5_000 })
    expect((await sweepGroups(api(), deps(), 5_000 + SWEEP_GRACE_MS)).ended).toEqual([100])
    expect(fake.session.agentGroupFree).toEqual({})
  })

  it('one refused ungroup never keeps the other tabs in the group', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100); tab(11, AGENT_WIN, 100)
    const a = api()
    const refusing = { ...a, tabs: { ...a.tabs, ungroup: async (id: number) => { if (id === 10) throw new Error('Tabs cannot be edited right now'); return a.tabs.ungroup(id) } } }
    await sweepGroups(refusing, deps(), 0)
    expect(await sweepGroups(refusing, deps(), SWEEP_GRACE_MS)).toEqual({ ended: [100], ungrouped: [11], refused: [10] })
  })

  it('a group with a held tab is never touched, and its clock starts again once a tab is held', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100)
    tab(11, AGENT_WIN, 100)
    held = new Set([11])
    const t0 = 1_000_000
    await sweepGroups(api(), deps(), t0)
    expect((await sweepGroups(api(), deps(), t0 + 10 * SWEEP_GRACE_MS)).ended).toEqual([])
    held = new Set()
    await sweepGroups(api(), deps(), t0 + 11 * SWEEP_GRACE_MS)
    held = new Set([10])
    await sweepGroups(api(), deps(), t0 + 12 * SWEEP_GRACE_MS)
    held = new Set()
    // Free again from here: a whole grace before it ends.
    expect((await sweepGroups(api(), deps(), t0 + 13 * SWEEP_GRACE_MS)).ended).toEqual([])
    expect((await sweepGroups(api(), deps(), t0 + 14 * SWEEP_GRACE_MS)).ended).toEqual([100])
  })

  it('a task group in the person\'s own window ends the same way: ungrouped, never closed', async () => {
    group(200, PERSON_WIN, 'walnut-task')
    tab(20, PERSON_WIN, 200)
    await sweepGroups(api(), deps(), 0)
    expect(await sweepGroups(api(), deps(), SWEEP_GRACE_MS)).toEqual({ ended: [200], ungrouped: [20], refused: [] })
    expect(fake.tabs.has(20)).toBe(true)
  })

  it('the retired relay\'s orange Walnut groups are ungrouped at once, nothing closed', async () => {
    group(300, AGENT_WIN, 'Walnut')
    tab(30, AGENT_WIN, 300)
    tab(31, PERSON_WIN, 301)
    group(301, PERSON_WIN, 'Walnut')
    expect(await sweepGroups(api(), deps(), 0)).toEqual({ ended: [300, 301], ungrouped: [30, 31], refused: [] })
    expect([...fake.tabs.keys()]).toEqual([30, 31])
  })

  it('a group the person made is never touched: any other title, or Walnut in another colour', async () => {
    group(400, PERSON_WIN, 'Focus')
    group(401, PERSON_WIN, 'Walnut', 'blue')
    group(402, PERSON_WIN, 'Walnut 51213')
    group(403, AGENT_WIN, 'Walnut-notes')
    tab(40, PERSON_WIN, 400); tab(41, PERSON_WIN, 401); tab(42, PERSON_WIN, 402); tab(43, AGENT_WIN, 403)
    await sweepGroups(api(), deps(), 0)
    expect(await sweepGroups(api(), deps(), 10 * SWEEP_GRACE_MS)).toEqual({ ended: [], ungrouped: [], refused: [] })
    expect(fake.log).toEqual([])
  })

  it('the clock of a group that closed meanwhile is forgotten (a new group with its id starts afresh)', async () => {
    group(500, AGENT_WIN, 'walnut-a')
    tab(50, AGENT_WIN, 500)
    await sweepGroups(api(), deps(), 0)
    fake.tabs.delete(50)
    await sweepGroups(api(), deps(), 1)
    tab(51, AGENT_WIN, 500)
    expect((await sweepGroups(api(), deps(), SWEEP_GRACE_MS + 1)).ended).toEqual([])
  })
})

describe('closing a tab', () => {
  it('a tab of a task\'s group (or the relay\'s) leaves it first; a tab of the person\'s own group is closed as it is', async () => {
    const { closeTab } = await import('../../../packages/browser-extension/src/tab-close')
    group(800, AGENT_WIN, 'walnut-task'); group(801, PERSON_WIN, 'Focus'); group(802, PERSON_WIN, 'Walnut')
    tab(80, AGENT_WIN, 800); tab(81, PERSON_WIN, 801); tab(82, PERSON_WIN, 802)
    for (const id of [80, 81, 82]) expect(await closeTab(id)).toBe(true)
    expect(fake.log).toEqual(['ungroup 80', 'close 80', 'close 81', 'ungroup 82', 'close 82'])
  })
})

describe('grouping an agent\'s tab', () => {
  it('a grouping queued before the person took the tab (Stop) never puts it in the task\'s group', async () => {
    tab(61, AGENT_WIN, -1)
    let grouped = 0
    const gapi = { ...api(), tabs: { ...api().tabs, group: async () => { grouped++; return 999 } }, tabGroups: { ...api().tabGroups, update: async () => undefined } }
    await groupAgentTab(gapi, 61, 'task:t1', 'ios share', AGENT_WIN, async () => false)
    expect(grouped).toBe(0)
    await groupAgentTab(gapi, 61, 'task:t1', 'ios share', AGENT_WIN, async () => true)
    expect(grouped).toBe(1)
  })
})

describe('a tab the person takes', () => {
  it('leaves its task\'s group in the agent window, and only there', async () => {
    group(700, AGENT_WIN, 'walnut-task')
    group(701, PERSON_WIN, 'walnut-task')
    tab(70, AGENT_WIN, 700, { mutedInfo: { muted: true } })
    tab(71, PERSON_WIN, 701)
    // The agent window is told by its own page (agent-groups-person.ts agentWindowsNow).
    tab(72, AGENT_WIN, -1, { url: 'chrome-extension://walnut/agent-window.html' })
    await forgetAgentMade(70)
    await forgetAgentMade(71)
    expect(fake.tabs.get(70)!.groupId).toBe(-1)
    expect(fake.tabs.get(71)!.groupId).toBe(701)
  })
})
