/**
 * With Threads off (thread id links are part of Threads, once experiment thread_id_links), nothing of the thread id link runs (web/src/utils/open-anywhere.ts):
 * a model can still write the anchor itself as raw HTML (`<a class="thread-link" data-thread-link="th-...">`,
 * which the sanitizer keeps), and a click on it must start no lookup. On, the same anchor opens its thread.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const spy = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('@/utils/thread-link-open', () => ({ openThreadLink: spy.open }))
vi.mock('@/api/files', () => ({ locatePath: vi.fn() }))
vi.mock('@/popout/openPopout', () => ({ isPopoutPath: () => false }))

const { openAgentLink } = await import('../../web/src/utils/open-anywhere')
const { resetThreadLinkFactsForTesting, setThreadLinksOn } = await import('../../web/src/utils/thread-link-facts')

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document })
})

afterEach(() => {
  resetThreadLinkFactsForTesting()
  spy.open.mockClear()
})

function anchor(): HTMLAnchorElement {
  const holder = document.createElement('div')
  holder.innerHTML = '<a class="thread-link" data-thread-link="th-3fa9c01b7e22" href="#">the compost card</a>'
  return holder.querySelector('a') as HTMLAnchorElement
}

describe('a thread link anchor with Threads off', () => {
  it('starts no lookup; with Threads on, the same anchor opens its thread', () => {
    setThreadLinksOn(false)
    openAgentLink(anchor())
    expect(spy.open).not.toHaveBeenCalled()
    setThreadLinksOn(true)
    const a = anchor()
    openAgentLink(a)
    expect(spy.open).toHaveBeenCalledWith('th-3fa9c01b7e22', a)
  })
})
