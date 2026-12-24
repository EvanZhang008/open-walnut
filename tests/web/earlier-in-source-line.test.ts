/**
 * The line at the top of a fork whose earlier part is in its source
 * (web/src/components/sessions/EarlierInSourceLine.tsx): when it shows, and what it opens.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

/** What the line did, in order. */
const did = vi.hoisted(() => [] as string[])
vi.mock('../../web/src/components/sessions/EngineSwitch', () => ({ markOpenedOnPurpose: (id: string) => { did.push(`stay on ${id}`) } }))

const { MemoryRouter, useLocation } = await import('../../web/node_modules/react-router-dom')
const { EarlierInSourceLine, showsEarlierInSource } = await import('../../web/src/components/sessions/EarlierInSourceLine')

describe('when the line shows', () => {
  const top = { earlierInSource: true, undrawnRows: 0, olderHidden: 0, olderWindowed: false, olderUnavailable: false }
  it('only when the server said so and nothing older is left to load or to draw', () => {
    expect(showsEarlierInSource(top)).toBe(true)
    expect(showsEarlierInSource({ ...top, earlierInSource: false })).toBe(false)
    expect(showsEarlierInSource({ ...top, undrawnRows: 3 })).toBe(false)
    expect(showsEarlierInSource({ ...top, olderHidden: 12 })).toBe(false)
    expect(showsEarlierInSource({ ...top, olderWindowed: true })).toBe(false)
    expect(showsEarlierInSource({ ...top, olderUnavailable: true })).toBe(false)
  })

  it('never in the side-chat drawer, whose source is the chat beside it: the drawer names no source', () => {
    const src = (file: string) => readFileSync(join(__dirname, '../../web/src/components/sessions', file), 'utf8')
    expect(src('SideQuestionDrawer.tsx')).toContain('<SessionChatHistory')
    expect(src('SideQuestionDrawer.tsx')).not.toContain('forkSourceId')
    // The chat draws it only for a named source.
    expect(src('SessionChatHistory.tsx')).toMatch(/forkSourceId && showsEarlierInSource\(/)
    expect(src('SessionPanel.tsx')).toContain('forkSourceId={session?.forkedFromSessionId}')
  })
})

it('a fork that says so has no first message of its conversation to pin: the panel leaves its own first row out', () => {
  const panel = readFileSync(join(__dirname, '../../web/src/components/sessions/SessionPanel.tsx'), 'utf8')
  expect(panel).toContain('earlierInSource: historyEarlierInSource,')
  expect(panel).toMatch(/historyInitialUserText\s*\?\? \([^?]*&& !historyEarlierInSource\s*\?/)
})

// 2026-12-24: with no first message named (its source's host away, a degraded answer), the panel took
// a fork's own first row: a line it queued, or the summary its copy begins with.
it('a fork never has its own first row pinned as the conversation\'s first message: only the server names one', () => {
  const panel = readFileSync(join(__dirname, '../../web/src/components/sessions/SessionPanel.tsx'), 'utf8')
  expect(panel).toContain('const forkedSession = !!session?.forkedFromSessionId;')
  expect(panel).toMatch(/historyInitialUserText\s*\?\? \(!forkedSession && /)
})

describe('what the line opens', () => {
  beforeAll(() => {
    const dom = parseHTML('<html><body></body></html>')
    Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  })
  let root: ReturnType<typeof createRoot> | undefined
  afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; did.length = 0 })

  let at = ''
  function Where() { const l = useLocation(); at = l.pathname + l.search; return null }
  async function draw(onSessionClick?: (id: string) => void): Promise<HTMLElement> {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(createElement(MemoryRouter, null, createElement(EarlierInSourceLine, { sourceId: 'src-1', ...(onSessionClick ? { onSessionClick } : {}) }), createElement(Where)))
    })
    return host
  }
  const press = async (host: HTMLElement) => {
    await act(async () => { host.querySelector('button')!.dispatchEvent(new window.Event('click', { bubbles: true })) })
  }

  it('says where the earlier part is, and opens the source the way the panel opens a session', async () => {
    const host = await draw((id) => { did.push(`open ${id}`) })
    expect(host.querySelector('.session-fork-divider-label')!.textContent).toBe('Earlier messages are in the original session')
    expect(host.querySelector('button')!.textContent).toBe('Open it')
    await press(host)
    // Said first: a source an engine switch or a move put away would else jump to the task's current session.
    expect(did).toEqual(['stay on src-1', 'open src-1'])
    expect(at).toBe('/')
  })

  it('goes to the source\'s own page where the panel has no way of its own', async () => {
    await press(await draw())
    expect(did).toEqual(['stay on src-1'])
    expect(at).toBe('/sessions?id=src-1')
  })
})
