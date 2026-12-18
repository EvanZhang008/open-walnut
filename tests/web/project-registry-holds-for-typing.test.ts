/**
 * A server answer of the project registry (web/src/hooks/useProjectRegistry.ts) reaches its readers
 * only when he is not typing.
 *
 * Every reader of the registry draws when its snapshot changes, and Home (MainPage) and its task
 * list (TodoPanel) both read it. 2026-12-18, the typing spec's rounds in a browser, read at the
 * source: the server pushed `project:created` in the middle of a burst of keys (a project its
 * start-up had just made), the store's own read a moment after the push brought one more row, and
 * Home drew twice and the list twice between two keys, with no task written. Nothing else differed
 * between the two answers, and no reader had mounted. The task list's server writes wait for the
 * typing (hooks/useHeldWhileTyping.ts); so does a server answer here. Never held: the first answer
 * (nothing stands in its place), and what the page itself wrote.
 *
 * Hook-without-a-DOM technique of project-registry-recovery.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../web/node_modules/react', () => ({
  useSyncExternalStore: <T,>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T): T => {
    subscribe(() => {})
    return getSnapshot()
  },
  useMemo: <T,>(fn: () => T) => fn(),
  useCallback: <T,>(fn: T) => fn,
}))

const pushes = vi.hoisted(() => new Map<string, (data: unknown) => void>())
vi.mock('@/api/ws', () => ({ wsClient: { onEvent(name: string, fn: (data: unknown) => void) { pushes.set(name, fn) }, offEvent() {} } }))
vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const projectsApi = vi.hoisted(() => ({ fetchProjects: vi.fn<() => Promise<unknown>>() }))
vi.mock('@/api/projects', () => projectsApi)

const { useProjectRegistry, renameProjectLocal, refreshProjectRegistry, resetProjectRegistryForTests } = await import('@/hooks/useProjectRegistry')
const { TYPING_QUIET_MS, resetTypingForTests, typed, typingNow } = await import('@/utils/typing-now')

const counts = { todo: 1, active: 0, done: 0 }
const row = (name: string, metadata: Record<string, unknown> = {}) => ({ name, source: 'local', favorite: false, counts, metadata })
const answer = (...names: string[]) => ({ projects: names.map((n) => row(n)), inbox: { counts, name: 'Inbox' } })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  vi.clearAllMocks()
  resetProjectRegistryForTests()
})

afterEach(() => {
  resetTypingForTests()
  vi.useRealTimers()
})

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** What every reader holds now. The same array until the snapshot changes. */
const shown = () => useProjectRegistry().projectNames

/** The page's first read of the registry. */
async function firstLoad(...names: string[]): Promise<void> {
  projectsApi.fetchProjects.mockResolvedValue(answer(...names))
  useProjectRegistry()
  await wait(0)
  expect(useProjectRegistry().loaded).toBe(true)
}
/** The server says a project changed, and answers the read that follows with `names`. */
async function push(...names: string[]): Promise<void> {
  projectsApi.fetchProjects.mockResolvedValue(answer(...names))
  pushes.get('project:created')!({})
  // The read is asked a moment after the push (one read for a burst of them), and answered.
  await wait(300)
}

describe('a server answer of the project registry waits for his typing', () => {
  it('nobody typing: it shows as it comes', async () => {
    await firstLoad('Marina')
    await push('Jetty', 'Marina')
    expect(shown()).toEqual(['Jetty', 'Marina'])
  })

  it('he types: no reader hears of it between two keys, and it shows once he stops', async () => {
    await firstLoad('Marina')
    const before = shown()
    typed()
    await push('Jetty', 'Marina')
    expect(projectsApi.fetchProjects, 'the read was made').toHaveBeenCalledTimes(2)
    expect(shown(), 'the snapshot every reader holds is the one from before').toBe(before)
    // He types on for two seconds: still nothing.
    for (let i = 0; i < 4; i++) { typed(); await wait(TYPING_QUIET_MS / 2) }
    expect(typingNow()).toBe(true)
    expect(shown()).toBe(before)
    // He stops: it shows with the end of the burst.
    await wait(TYPING_QUIET_MS)
    expect(typingNow()).toBe(false)
    expect(shown()).toEqual(['Jetty', 'Marina'])
  })

  // The other way a read starts with nobody acting: a reader that mounts when the list is over
  // 15 s old reads it again (subscribing is the load trigger).
  it('a read made because the list had grown old waits the same way', async () => {
    await firstLoad('Marina')
    const before = shown()
    await wait(16_000)
    typed()
    projectsApi.fetchProjects.mockResolvedValue(answer('Jetty', 'Marina'))
    useProjectRegistry()
    await wait(0)
    expect(projectsApi.fetchProjects).toHaveBeenCalledTimes(2)
    expect(shown()).toBe(before)
    await wait(TYPING_QUIET_MS + 1)
    expect(shown()).toEqual(['Jetty', 'Marina'])
  })

  it('two answers while he types: the newer one is what shows, once', async () => {
    await firstLoad('Marina')
    const before = shown()
    typed()
    await push('Jetty', 'Marina')
    typed()
    await push('Jetty', 'Marina', 'Quay')
    expect(shown()).toBe(before)
    await wait(TYPING_QUIET_MS + 1)
    const after = shown()
    expect(after).toEqual(['Jetty', 'Marina', 'Quay'])
    // Nothing more comes with the next burst's end.
    typed()
    await wait(TYPING_QUIET_MS + 1)
    expect(shown()).toBe(after)
  })
})

describe('what is never held', () => {
  it('the first answer: there is nothing to show in its place', async () => {
    typed()
    await firstLoad('Marina')
    expect(typingNow()).toBe(true)
    expect(shown()).toEqual(['Marina'])
  })

  it('the page\'s own write shows with the write, and brings the answer that was waiting', async () => {
    await firstLoad('Marina')
    typed()
    await push('Jetty', 'Marina')
    expect(shown()).toEqual(['Marina'])
    renameProjectLocal('Marina', 'Marina Bay')
    expect(typingNow()).toBe(true)
    expect(shown()).toEqual(['Jetty', 'Marina Bay'])
  })

  it('the answer to the page\'s own write shows as it comes, typing or not', async () => {
    await firstLoad('Marina')
    typed()
    const settle = renameProjectLocal('Marina', 'Quay')
    // The server's own row for it, with a folder the page did not know.
    projectsApi.fetchProjects.mockResolvedValue({ projects: [row('Quay', { default_cwd: '/work/quay' })], inbox: { counts, name: 'Inbox' } })
    settle(true)
    await wait(0)
    expect(typingNow()).toBe(true)
    expect(useProjectRegistry().rows.map((r) => [r.name, r.defaultCwd])).toEqual([['Quay', '/work/quay']])
  })

  it('a read the page asked for by name shows as it comes', async () => {
    await firstLoad('Marina')
    typed()
    projectsApi.fetchProjects.mockResolvedValue(answer('Jetty', 'Marina'))
    refreshProjectRegistry()
    await wait(0)
    expect(typingNow()).toBe(true)
    expect(shown()).toEqual(['Jetty', 'Marina'])
  })
})
