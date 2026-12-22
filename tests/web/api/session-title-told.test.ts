/**
 * Every way this page learns a session's title tells the label store.
 *
 * A surface that holds a session's record from one fetch (a popped-out chat's window title, a
 * session finder's row) shows the title the store was told last, and the record's own only while
 * the store knows none (web/src/stores/entity-label-store.ts sessionRecordTitle). That is right
 * only while the store is never behind a record such a surface holds, and while a rename reaches
 * the store whichever window made it. Held here, with the app's own web/src/api/sessions.ts and
 * only the requests replaced:
 *  - a rename tells the store at once, before the server answers (the header of a chat, also in a
 *    popped-out window), and puts the old title back when the server refuses;
 *  - a read of a session's record tells it the record's title, so a rename made in another window
 *    arrives with the panel's next read of the record;
 *  - a search tells it the title of every hit, so the finder's rows are never ahead of the store.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), apiPatch: vi.fn() }))

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, apiGet: mocks.apiGet, apiPatch: mocks.apiPatch }
})

import { fetchSession, renameSession, searchSessions } from '@/api/sessions'
import { lookupSessionTitle, resetEntityLabelsForTesting } from '@/stores/entity-label-store'

const record = (id: string, title: string) => ({ claudeSessionId: id, title, process_status: 'stopped', work_status: 'agent_complete' })

beforeEach(() => {
  mocks.apiGet.mockReset()
  mocks.apiPatch.mockReset()
  resetEntityLabelsForTesting()
})

describe('the label store is told a session\'s title', () => {
  it('by a rename at once, before the server answers; a refused rename puts the old title back', async () => {
    let answer!: (value: unknown) => void
    mocks.apiPatch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const renamed = renameSession('sess-a', 'Evening round', 'Morning round')
    expect(lookupSessionTitle('sess-a')).toBe('Evening round')
    answer({ session: record('sess-a', 'Evening round') })
    await renamed
    expect(lookupSessionTitle('sess-a')).toBe('Evening round')

    mocks.apiPatch.mockRejectedValueOnce(new Error('refused'))
    await expect(renameSession('sess-a', 'Night round', 'Evening round')).rejects.toThrow('refused')
    expect(lookupSessionTitle('sess-a')).toBe('Evening round')
  })

  it('by every read of its record: a rename made in another window comes with the next read', async () => {
    mocks.apiGet.mockResolvedValueOnce({ session: record('sess-b', 'Morning round') })
    expect((await fetchSession('sess-b'))?.title).toBe('Morning round')
    expect(lookupSessionTitle('sess-b')).toBe('Morning round')

    mocks.apiGet.mockResolvedValueOnce({ session: record('sess-b', 'Evening round') })
    await fetchSession('sess-b')
    expect(lookupSessionTitle('sess-b')).toBe('Evening round')
  })

  it('by a search, for every hit', async () => {
    mocks.apiGet.mockResolvedValueOnce({ sessions: [record('sess-c', 'Bean bed'), record('sess-d', 'Net the brassicas')] })
    await searchSessions('bed')
    expect(lookupSessionTitle('sess-c')).toBe('Bean bed')
    expect(lookupSessionTitle('sess-d')).toBe('Net the brassicas')
  })
})
