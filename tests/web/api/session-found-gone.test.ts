/**
 * A session the server has no record of is over (web/src/utils/found-gone.ts): after a load of the page's own, its panel
 * is missing for that and not by the load. Only the server's own "no such session" says so, and a record read later takes it back.
 */
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiGet: vi.fn() }))
vi.mock('@/api/client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api/client')>()), apiGet: mocks.apiGet }))

import { ApiError } from '@/api/api-error'
import { fetchSession } from '@/api/sessions'
import { foundThere, isGone } from '@/utils/found-gone'

beforeEach(() => { mocks.apiGet.mockReset(); foundThere('sess-a') })

it('no record on the server: it is over, until a record is read', async () => {
  mocks.apiGet.mockRejectedValueOnce(new ApiError(404, 'no such session'))
  expect(await fetchSession('sess-a')).toBeNull()
  expect(isGone('sess-a')).toBe(true)
  mocks.apiGet.mockResolvedValueOnce({ session: { claudeSessionId: 'sess-a', title: 'Morning round', process_status: 'stopped', work_status: 'agent_complete' } })
  await fetchSession('sess-a')
  expect(isGone('sess-a')).toBe(false)
})

it.each([['a server that fails', () => new ApiError(503, 'not now')], ['no connection', () => new TypeError('Failed to fetch')]])('%s says nothing of it', async (_, why) => {
  mocks.apiGet.mockRejectedValueOnce(why())
  await expect(fetchSession('sess-a')).rejects.toThrow()
  expect(isGone('sess-a')).toBe(false)
})
