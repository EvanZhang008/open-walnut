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
 *   - a group with a held tab ends once its task has been quiet for QUIET_END_MS (none of its
 *     commands running, none watched; only the task's own steps count, never the person looking),
 *     never while busy; a handed tab goes back where it was, a refusal keeps its place; the task's
 *     next step regroups only what the sweep took out;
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

const { sweepGroups, SWEEP_GRACE_MS, QUIET_END_MS } = await import('../../../packages/browser-extension/src/agent-group-sweep')
const { groupAgentTab, GROUP_COLOR } = await import('../../../packages/browser-extension/src/agent-groups')
const { forgetAgentMade } = await import('../../../packages/browser-extension/src/agent-tidy')

const AGENT_WIN = 3
const PERSON_WIN = 5
let held = new Set<number>()

const api = () => (globalThis as any).chrome
let owners = new Map<number, string>()
let busy = new Set<string>()
let restored: number[] = []
let refusing: number[] = []
let stepped = new Map<string, number>()
const deps = () => ({
  holder: async (id: number) => held.has(id) ? owners.get(id) ?? 'task:t' : undefined,
  busy: (o: string) => busy.has(o),
  lastStep: (o: string) => stepped.get(o),
  restore: async (id: number) => {
    if (refusing.includes(id)) return 'refused' as const
    if (!restored.includes(id)) return 'none' as const
    fake.tabs.get(id)!.groupId = -1; fake.log.push(`restore ${id}`); return 'restored' as const
  },
})
const tab = (id: number, windowId: number, groupId: number, extra: Partial<T> = {}) => fake.tabs.set(id, { id, windowId, groupId, ...extra })
const group = (id: number, windowId: number, title: string, color = GROUP_COLOR) => fake.groups.set(id, { id, windowId, title, color })

beforeEach(() => {
  fake.session = { agentWindow: AGENT_WIN, agentTabs: {} }
  fake.tabs = new Map()
  fake.groups = new Map()
  fake.log = []
  fake.focused = new Set()
  held = new Set()
  owners = new Map()
  busy = new Set()
  restored = []
  refusing = []
  stepped = new Map()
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

  it('a group with a held tab waits for its task to be quiet, then ends: held is not forever', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100); tab(11, AGENT_WIN, 100)
    held = new Set([11]); owners = new Map([[11, 'task:a']])
    const t0 = 1_000_000
    fake.session.agentGroupUsed = { 'task:a': t0 }
    expect((await sweepGroups(api(), deps(), t0 + QUIET_END_MS - 1)).ended).toEqual([])
    // A step of the task's meanwhile (noteGroupUse) moves its clock.
    fake.session.agentGroupUsed = { 'task:a': t0 + QUIET_END_MS - 1 }
    expect((await sweepGroups(api(), deps(), t0 + QUIET_END_MS + 1)).ended).toEqual([])
    expect(await sweepGroups(api(), deps(), t0 + 2 * QUIET_END_MS)).toEqual({ ended: [100], ungrouped: [10, 11], refused: [] })
    expect([...fake.tabs.keys()]).toEqual([10, 11])
  })

  it('a held group never ends while its task runs a command or the person watches it', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100)
    held = new Set([10]); owners = new Map([[10, 'task:a']]); busy = new Set(['task:a'])
    fake.session.agentGroupUsed = { 'task:a': 0 }
    expect((await sweepGroups(api(), deps(), 10 * QUIET_END_MS)).ended).toEqual([])
  })

  it('two tasks in one group: it ends only once both are quiet', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100); tab(11, AGENT_WIN, 100)
    held = new Set([10, 11]); owners = new Map([[10, 'task:a'], [11, 'task:b']])
    fake.session.agentGroupUsed = { 'task:a': 0, 'task:b': QUIET_END_MS }
    expect((await sweepGroups(api(), deps(), QUIET_END_MS + 1)).ended).toEqual([])
    expect((await sweepGroups(api(), deps(), 2 * QUIET_END_MS)).ended).toEqual([100])
  })

  it('a task never seen used (a background that started after its last step) starts its clock at the sweep', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100)
    held = new Set([10]); owners = new Map([[10, 'task:a']])
    expect((await sweepGroups(api(), deps(), 5_000)).ended).toEqual([])
    expect(fake.session.agentGroupUsed).toEqual({ 'task:a': 5_000 })
    expect((await sweepGroups(api(), deps(), 5_000 + QUIET_END_MS)).ended).toEqual([100])
  })

  it('a quiet held tab the person handed over goes back where it was, not only out of the group', async () => {
    group(200, PERSON_WIN, 'walnut-task')
    tab(20, PERSON_WIN, 200)
    held = new Set([20]); owners = new Map([[20, 'task:a']]); restored = [20]
    fake.session.agentGroupUsed = { 'task:a': 0 }
    expect(await sweepGroups(api(), deps(), QUIET_END_MS)).toEqual({ ended: [200], ungrouped: [20], refused: [] })
    expect(fake.log).toEqual(['restore 20'])
  })

  it('a step that just ended counts before its storage write lands (the in-memory clock)', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100)
    held = new Set([10]); owners = new Map([[10, 'task:a']])
    fake.session.agentGroupUsed = { 'task:a': 0 }
    stepped = new Map([['task:a', QUIET_END_MS]])
    expect((await sweepGroups(api(), deps(), QUIET_END_MS + 1)).ended).toEqual([])
  })

  it('a refused restore keeps the handed tab in the group, its place kept for the next sweep', async () => {
    group(200, PERSON_WIN, 'walnut-task')
    tab(20, PERSON_WIN, 200)
    held = new Set([20]); owners = new Map([[20, 'task:a']]); refusing = [20]
    fake.session.agentGroupUsed = { 'task:a': 0 }
    expect(await sweepGroups(api(), deps(), QUIET_END_MS)).toEqual({ ended: [200], ungrouped: [], refused: [20] })
    expect(fake.tabs.get(20)!.groupId).toBe(200)
  })

  it('held agent-window tabs it takes out are listed for their next step; handed ones and relay ones are not', async () => {
    group(100, AGENT_WIN, 'walnut-task'); group(200, PERSON_WIN, 'walnut-other'); group(300, AGENT_WIN, 'Walnut')
    tab(10, AGENT_WIN, 100); tab(20, PERSON_WIN, 200); tab(30, AGENT_WIN, 300)
    held = new Set([10, 20]); owners = new Map([[10, 'task:a'], [20, 'task:b']]); restored = [20]
    fake.session.agentGroupUsed = { 'task:a': 0, 'task:b': 0 }
    await sweepGroups(api(), deps(), QUIET_END_MS)
    expect(fake.session.agentGroupQuiet).toEqual({ 10: 'task:a' })
  })

  it('the clock it starts for an unseen task never overwrites a step written meanwhile', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100)
    held = new Set([10]); owners = new Map([[10, 'task:a']])
    const a = api()
    let first = true
    const racing = { ...a, storage: { session: { ...a.storage.session, get: async (k: string) => {
      if (k === 'agentGroupUsed' && first) { first = false; fake.session.agentGroupUsed = { 'task:a': 4_000 }; return {} }
      return a.storage.session.get(k)
    } } } }
    await sweepGroups(racing, deps(), 5_000)
    expect(fake.session.agentGroupUsed).toEqual({ 'task:a': 4_000 })
  })

  it('a group with no held tab still waits its grace: a held one becoming free starts the clock', async () => {
    group(100, AGENT_WIN, 'walnut-task')
    tab(10, AGENT_WIN, 100)
    held = new Set([10]); fake.session.agentGroupUsed = { 'task:t': 0 }; busy = new Set(['task:t'])
    await sweepGroups(api(), deps(), 0)
    held = new Set(); busy = new Set()
    expect((await sweepGroups(api(), deps(), 1_000)).ended).toEqual([])
    expect((await sweepGroups(api(), deps(), 1_000 + SWEEP_GRACE_MS)).ended).toEqual([100])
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

describe('a task working again after its group ended', () => {
  it('its next step puts a tab the sweep took out back in its group, once; a tab the person dragged out stays out', async () => {
    const { regroupQuietTab } = await import('../../../packages/browser-extension/src/agent-group-sweep')
    tab(62, AGENT_WIN, -1); tab(63, AGENT_WIN, -1)
    fake.session.agentTabs = { 62: { owner: 'task:t1', who: 'ios share', grant: 'g1' }, 63: { owner: 'task:t1', who: 'ios share', grant: 'g2' } }
    fake.session.agentGroupQuiet = { 62: 'task:t1' }
    const a = api()
    const grouped: number[] = []
    a.tabs.group = async (o: { tabIds: number[] }) => { grouped.push(...o.tabIds); for (const id of o.tabIds) fake.tabs.get(id)!.groupId = 900; return 900 }
    a.tabGroups.update = async () => undefined
    await regroupQuietTab(62); await regroupQuietTab(63); await regroupQuietTab(62)
    expect(grouped).toEqual([62])
    expect(fake.session.agentGroupQuiet).toEqual({})
    delete a.tabs.group; delete a.tabGroups.update
  })
})

describe('the step clock', () => {
  it('a task step writes it; the person looking at the group (a fold that waits) never does', async () => {
    const g = await import('../../../packages/browser-extension/src/agent-groups')
    g.noteGroupUse(api(), 'task:look')
    g.noteTaskStep(api(), 'task:step')
    await g.inGroupChain(async () => undefined, undefined)
    expect(Object.keys((fake.session.agentGroupUsed ?? {}) as object)).toEqual(['task:step'])
    expect(g.lastTaskStep('task:step')).toBeTypeOf('number')
    expect(g.lastTaskStep('task:look')).toBeUndefined()
    g._resetGroupsForTesting()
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
