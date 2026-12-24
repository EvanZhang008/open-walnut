/**
 * The line at the top of a fork whose earlier part is in its source
 * (web/src/components/sessions/EarlierInSourceLine.tsx): when it shows, and what it opens.
 * And the line that stands there while the fork's sources could not be read just now
 * (HistoryNotReadable `earlier`): one line at most, never both, and "Try again" asks at once.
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
const { EarlierInSourceLine, earlierLineOf } = await import('../../web/src/components/sessions/EarlierInSourceLine')
const { HistoryNotReadable } = await import('../../web/src/components/sessions/HistoryNotReadable')

describe('the line at the top of a fork\'s rows', () => {
  const top = { notReadable: null, earlierInSource: true, undrawnRows: 0, olderHidden: 0, olderWindowed: false, olderUnavailable: false }
  it('says where the earlier part is only when the server said so and nothing older is left to load or to draw', () => {
    expect(earlierLineOf(top)).toBe('in-source')
    expect(earlierLineOf({ ...top, earlierInSource: false })).toBeNull()
    expect(earlierLineOf({ ...top, undrawnRows: 3 })).toBeNull()
    expect(earlierLineOf({ ...top, olderHidden: 12 })).toBeNull()
    expect(earlierLineOf({ ...top, olderWindowed: true })).toBeNull()
    expect(earlierLineOf({ ...top, olderUnavailable: true })).toBeNull()
  })

  it('says the sources could not be read now in its place, under the same rule: one line at most, never both', () => {
    const unread = { ...top, earlierInSource: false, notReadable: 'Reconnecting to devbox' }
    expect(earlierLineOf(unread)).toBe('not-readable')
    // Both said at once: the read that failed is what is known now, and it is asked again.
    expect(earlierLineOf({ ...unread, earlierInSource: true })).toBe('not-readable')
    expect(earlierLineOf({ ...unread, undrawnRows: 3 })).toBeNull()
    expect(earlierLineOf({ ...unread, olderHidden: 12 })).toBeNull()
    expect(earlierLineOf({ ...unread, olderWindowed: true })).toBeNull()
    expect(earlierLineOf({ ...unread, olderUnavailable: true })).toBeNull()
    // No words, no line.
    for (const notReadable of [null, undefined, '']) expect(earlierLineOf({ ...unread, notReadable })).toBeNull()
  })

  it('the chat draws each line only where it is the one picked, and neither in the side-chat drawer, whose source is the chat beside it', () => {
    const src = (file: string) => readFileSync(join(__dirname, '../../web/src/components/sessions', file), 'utf8')
    expect(src('SideQuestionDrawer.tsx')).toContain('<SessionChatHistory')
    expect(src('SideQuestionDrawer.tsx')).not.toContain('forkSourceId')
    // The chat picks a line only for a named source, and draws the one picked.
    const chat = src('SessionChatHistory.tsx')
    expect(chat).toMatch(/const earlierLine = !onQuestionPage && forkSourceId\s*\? earlierLineOf\(\{ notReadable: earlierNotReadable, earlierInSource, /)
    expect(chat).toMatch(/\{earlierLine === 'not-readable' && earlierNotReadable && \(\s*<HistoryNotReadable what="earlier" reason=\{earlierNotReadable\} onRetry=\{retryEarlier\} \/>/)
    expect(chat).toMatch(/\{earlierLine === 'in-source' && forkSourceId && \(\s*<EarlierInSourceLine /)
    // Nowhere else: a second place could draw one beside the other.
    expect(chat.match(/<EarlierInSourceLine /g)).toHaveLength(1)
    expect(chat.match(/what="earlier"/g)).toHaveLength(1)
    expect(src('SessionPanel.tsx')).toContain('forkSourceId={session?.forkedFromSessionId}')
  })

  // 2026-12-24 review: a fork with no row of its own yet, opened while its sources could not be read,
  // drew "No messages yet. Send a message below to start this conversation." beside the line that
  // says its earlier messages cannot be loaded right now.
  it('a fork with no row yet does not say "No messages yet" beside the line that its sources cannot be read', () => {
    const chat = readFileSync(join(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    expect(chat).toContain("const showsEmpty = nothingToShow && earlierLine !== 'not-readable';")
    // The empty state is drawn by that one name, and the word that the history is shown does not wait for it.
    expect(chat.match(/\{showsEmpty && \(/g)).toHaveLength(1)
    expect(chat).toMatch(/: nothingToShow \|\| !!error \? false/)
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

describe('the line while the sources could not be read just now', () => {
  beforeAll(() => {
    const dom = parseHTML('<html><body></body></html>')
    Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  })
  let root: ReturnType<typeof createRoot> | undefined
  afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined })
  async function draw(reason: string, onRetry: () => void): Promise<HTMLElement> {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => { root!.render(createElement(HistoryNotReadable, { what: 'earlier', reason, onRetry })) })
    return host.querySelector('[data-testid="history-not-readable-earlier"]') as HTMLElement
  }

  it('says they cannot be loaded right now, with the server\'s reason, and "Try again" asks at once', async () => {
    let asked = 0
    const line = await draw('Reconnecting to devbox', () => { asked++ })
    expect(line.querySelector('.empty-state-title')!.textContent).toBe('Earlier messages can\'t be loaded right now')
    expect(line.querySelector('.empty-state-hint')!.textContent).toBe('Reconnecting to devbox')
    const retry = line.querySelector('[data-testid="history-not-readable-retry"]')!
    expect(retry.textContent).toBe('Try again')
    await act(async () => { retry.dispatchEvent(new window.Event('click', { bubbles: true })) })
    expect(asked).toBe(1)
  })

  it('the history storage\'s own sentence is the reason, and a raw cause after it is folded away', async () => {
    const line = await draw('Walnut could not read this from your history storage. AccessDenied: s3://acme-history/x', () => {})
    expect(line.querySelector('.empty-state-hint')!.textContent).toBe('Walnut could not read this from your history storage.')
    expect(line.querySelector('details .empty-state-detail-text')!.textContent).toBe('AccessDenied: s3://acme-history/x')
  })
})
