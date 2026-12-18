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
const { TYPING_HOLD_MAX_MS, TYPING_QUIET_MS, resetTypingForTests, typed, typingNow } = await import('@/utils/typing-now')
const { ApiError } = await import('@/api/client')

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

  // The hold has a bound, as the task list's has (review r4 S4): a list is never older than it.
  it('he never stops: the answer shows at the burst\'s bound, once, and the next one waits again', async () => {
    await firstLoad('Marina')
    const before = shown()
    typed()
    await push('Jetty', 'Marina')
    const step = TYPING_QUIET_MS / 2
    for (let i = 0; i < Math.ceil(TYPING_HOLD_MAX_MS / step); i++) { typed(); await wait(step) }
    expect(typingNow()).toBe(true)
    expect(shown(), 'held for the whole burst so far').toBe(before)
    // The key that makes the burst as old as its bound; the bound is told after the frame that
    // follows (no frame here: a quarter of a second at most).
    typed()
    expect(shown(), 'not in the turn of that key').toBe(before)
    await wait(251)
    const atBound = shown()
    expect(atBound).toEqual(['Jetty', 'Marina'])
    // The burst goes on: the next answer waits again, for the pause this time.
    typed()
    await push('Jetty', 'Marina', 'Quay')
    expect(typingNow()).toBe(true)
    expect(shown()).toBe(atBound)
    await wait(TYPING_QUIET_MS + 1)
    expect(shown()).toEqual(['Jetty', 'Marina', 'Quay'])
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

// Review r4 S1. "The next answer is the page's own" was kept until an answer came. When the
// page's own read failed for good no answer came, and the next one the server brought on its own,
// minutes later, went through his typing: Home and its list drew between two keys. The fault the
// task list's own re-read had in review r3 (useTasks.ts, rereadOwn).
describe('the pass of the page\'s own read lasts only as long as that read', () => {
  it('the page\'s own read fails for good: the next answer the server brings on its own waits for his typing', async () => {
    await firstLoad('Marina')
    const before = shown()
    // A 4xx is not tried again: the read gives up at once.
    projectsApi.fetchProjects.mockRejectedValueOnce(new ApiError(404, 'Not Found'))
    refreshProjectRegistry()
    await wait(0)
    expect(projectsApi.fetchProjects).toHaveBeenCalledTimes(2)
    expect(shown()).toBe(before)
    // Two minutes later he types, and the server says a project was made.
    await wait(120_000)
    typed()
    await push('Jetty', 'Marina')
    expect(projectsApi.fetchProjects).toHaveBeenCalledTimes(3)
    expect(shown(), 'the server\'s own answer, not the page\'s: it waits').toBe(before)
    await wait(TYPING_QUIET_MS + 1)
    expect(shown()).toEqual(['Jetty', 'Marina'])
  })

  it('the same after a refused write of the page\'s own whose read back fails', async () => {
    await firstLoad('Marina')
    const settle = renameProjectLocal('Marina', 'Quay')
    projectsApi.fetchProjects.mockRejectedValueOnce(new ApiError(404, 'Not Found'))
    settle(false)
    await wait(0)
    const before = shown()
    expect(before, 'the refused rename is taken back').toEqual(['Marina'])
    await wait(120_000)
    typed()
    await push('Jetty', 'Marina')
    expect(shown()).toBe(before)
    await wait(TYPING_QUIET_MS + 1)
    expect(shown()).toEqual(['Jetty', 'Marina'])
  })

  // A read a newer one took the place of is not a failed read: the newer one brings the answer.
  it('an own read that a newer own read takes the place of: the newer one\'s answer still shows as it comes', async () => {
    await firstLoad('Marina')
    typed()
    // The first try times out, and the read waits two seconds to try again.
    projectsApi.fetchProjects.mockRejectedValueOnce(new DOMException('pool saturated', 'TimeoutError'))
    refreshProjectRegistry()
    await wait(0)
    projectsApi.fetchProjects.mockResolvedValue(answer('Jetty', 'Marina'))
    refreshProjectRegistry()
    await wait(0)
    expect(typingNow()).toBe(true)
    expect(shown()).toEqual(['Jetty', 'Marina'])
  })
})
