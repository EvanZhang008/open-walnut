/**
 * With the experiment threads_search off, nothing of the Threads view's search is in the page
 * (web/src/components/org/ThreadsViewSearch.tsx): no key, no field row, and no wrapper around the
 * view's scroller, so the list sits in its parent exactly as before the search existed.
 */
import { describe, expect, it } from 'vitest'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { ThreadsSearchHost, ThreadsSearchKey, ThreadsSearchRow } from '@/components/org/ThreadsViewSearch'
import type { ThreadsViewSearch } from '@/components/org/useThreadsViewSearch'

const off = { on: false, open: true, query: 'mulch', showHits: true } as unknown as ThreadsViewSearch

describe('threads view search with the experiment off', () => {
  it('draws no key and no field row', () => {
    expect(renderToStaticMarkup(createElement(ThreadsSearchKey, { search: off }))).toBe('')
    expect(renderToStaticMarkup(createElement(ThreadsSearchRow, { search: off }))).toBe('')
  })

  it('puts no wrapper around the view\'s scroller', () => {
    const list = createElement('div', { className: 'session-threads-body' }, 'cards')
    expect(renderToStaticMarkup(createElement(ThreadsSearchHost, { search: off }, list)))
      .toBe('<div class="session-threads-body">cards</div>')
  })
})
