/**
 * The chat's held-notes line (web/src/components/sessions/HeldNotesLine.tsx, experiment
 * held_notes_visible): one quiet folded line "N notes wait for this session's next message"
 * (singular for one), a click opens each note's full title, its sender and its time, a second
 * click folds it again, and nothing is drawn when nothing waits. Mounted for real (linkedom + the
 * web app's own React).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {}, offEvent: () => {} } }))

import { HeldNotesView, heldNotesGoesWords, heldNotesWords } from '../../web/src/components/sessions/HeldNotesLine'
import { pointInTime } from '../../src/core/time-words'
import type { HeldNote } from '../../web/src/api/held-notes'

const LONG = 'Alice: tomorrow 9am paper-boat race, first round on the pond, then the drying of the boats on the long rack for the 12/15 final, all by the old shed'
const notes: HeldNote[] = [
  { key: 'quiet-note:a', mid: 'm1', title: LONG, from: 'CRON - Water the beds', by: 'script', at: '2026-12-10T04:22:00.000Z' },
  { key: 'quiet-note:a', mid: 'm2', title: 'Bob: the old oven timer is being swapped out, the rye order next Mon-Tue', from: 'CRON - Water the beds', by: 'script', at: '2026-12-10T05:10:00.000Z' },
  { key: 'quiet-note:a', mid: 'm3', title: 'Bob wrote the seed list in T-100001', from: 'CRON - Water the beds', by: 'script', at: '2026-12-10T06:01:00.000Z' },
]

let win: Window & typeof globalThis
let host: HTMLElement
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
const render = async (node: unknown) => { await act(async () => { root!.render(node) }) }
const click = async (el: Element | null) => {
  expect(el).not.toBeNull()
  await act(async () => { el!.dispatchEvent(new win.Event('click', { bubbles: true })) })
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  win = dom.window as unknown as Window & typeof globalThis
})
class MemStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}

beforeEach(() => {
  ;(globalThis as { localStorage?: unknown }).localStorage = new MemStorage()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  host.remove()
})

describe('HeldNotesView', () => {
  it('says how many notes wait, one note in the singular', () => {
    expect(heldNotesWords(3)).toBe('3 held messages')
    expect(heldNotesWords(1)).toBe('1 held message')
  })

  it('draws nothing when nothing waits', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's1', notes: [] }))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
  })

  it('folded by default; a click lists each title in full with its sender and time; a second click folds it', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's1', notes }))
    const toggle = host.querySelector('[data-testid="held-notes-toggle"]')
    expect(toggle?.textContent).toContain('3 held messages')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('[data-testid="held-notes-list"]')).toBeNull()

    await click(toggle)
    const items = [...host.querySelectorAll('.held-notes-item')]
    expect(items).toHaveLength(3)
    expect(items[0].querySelector('.held-notes-title')?.textContent).toBe(LONG)
    expect(items[0].querySelector('.held-notes-meta')?.textContent).toContain('CRON - Water the beds')
    expect(items[0].querySelector('time')?.getAttribute('dateTime') ?? items[0].querySelector('time')?.getAttribute('datetime')).toBe('2026-12-10T04:22:00.000Z')
    expect(host.querySelector('[data-testid="held-notes-toggle"]')?.getAttribute('aria-expanded')).toBe('true')

    // Only the count is a live region, never the list a click opened.
    expect(host.querySelector('[data-testid="held-notes-line"]')?.getAttribute('role')).toBeNull()
    const live = [...host.querySelectorAll('[role="status"]')]
    expect(live).toHaveLength(1)
    expect(live[0]!.classList.contains('held-notes-head')).toBe(true)
    expect(live[0]!.textContent).toContain('3 held messages')
    expect(live[0]!.querySelector('[data-testid="held-notes-list"], .held-notes-item')).toBeNull()

    await click(host.querySelector('[data-testid="held-notes-toggle"]'))
    expect(host.querySelector('[data-testid="held-notes-list"]')).toBeNull()
  })

  it('its open state is kept per session', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's1', notes }))
    await click(host.querySelector('[data-testid="held-notes-toggle"]'))
    await render(createElement(HeldNotesView, { sessionId: 's3', notes }))
    expect(host.querySelector('[data-testid="held-notes-list"]')).toBeNull()
    await render(createElement(HeldNotesView, { sessionId: 's1', notes }))
    expect(host.querySelector('[data-testid="held-notes-list"]')).not.toBeNull()
  })

  it('its × hides it until a note it has not shown comes; a note leaving does not bring it back', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's1', notes: notes.slice(0, 2) }))
    await click(host.querySelector('[data-testid="held-notes-close"]'))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
    // One of them rode away: still hidden.
    await render(createElement(HeldNotesView, { sessionId: 's1', notes: notes.slice(1, 2) }))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
    // A new one: back, with every note still waiting.
    await render(createElement(HeldNotesView, { sessionId: 's1', notes: notes.slice(1) }))
    expect(host.querySelector('[data-testid="held-notes-toggle"]')?.textContent).toContain('2 held messages')
    // Another session's line is its own.
    await click(host.querySelector('[data-testid="held-notes-close"]'))
    await render(createElement(HeldNotesView, { sessionId: 's9', notes: notes.slice(1) }))
    expect(host.querySelector('[data-testid="held-notes-line"]')).not.toBeNull()
  })

  it('a list that cannot be read says so, never nothing and never notes', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's5', notes: [], unavailable: 'leader', sessionOpen: true }))
    const line = host.querySelector('[data-testid="held-notes-line"]')
    expect(line?.getAttribute('data-unavailable')).toBe('leader')
    expect(line?.textContent).toMatch(/open this chat there to see them/)
    expect([...host.querySelectorAll('[role="status"]')].map((el) => el.textContent)).toEqual([line?.querySelector('.held-notes-unavailable')?.textContent])
    expect(host.querySelector('[data-testid="held-notes-toggle"]')).toBeNull()
    expect(host.querySelector('[data-testid="held-notes-retry"]')).toBeNull()
    await render(createElement(HeldNotesView, { sessionId: 's5', notes: [], unavailable: 'unread' }))
    expect(host.querySelector('[data-testid="held-notes-line"]')?.textContent).toMatch(/could not read this session's held messages from its store/)
    let retried = 0
    await render(createElement(HeldNotesView, { sessionId: 's5', notes: [], unavailable: 'failed', onRetry: () => { retried++ } }))
    expect(host.querySelector('[data-testid="held-notes-line"]')?.textContent).toMatch(/could not be read now/)
    await click(host.querySelector('[data-testid="held-notes-retry"]'))
    expect(retried).toBe(1)
  })

  it('on a replica, the "on your Mac" line shows only in an open session\'s chat, and its × keeps it closed in every chat', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's7', notes: [], unavailable: 'leader', sessionOpen: false }))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
    await render(createElement(HeldNotesView, { sessionId: 's7', notes: [], unavailable: 'leader', sessionOpen: true }))
    await click(host.querySelector('[data-testid="held-notes-close"]'))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
    // Another session's chat, and the same chat drawn again (a reload): still closed.
    await render(createElement(HeldNotesView, { sessionId: 's8', notes: [], unavailable: 'leader', sessionOpen: true }))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
    await act(async () => { root!.unmount() })
    root = createRoot(host)
    await render(createElement(HeldNotesView, { sessionId: 's7', notes: [], unavailable: 'leader', sessionOpen: true }))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
    // Notes this server does keep still show.
    await render(createElement(HeldNotesView, { sessionId: 's7', notes }))
    expect(host.querySelector('[data-testid="held-notes-toggle"]')).not.toBeNull()
  })

  it('titles wrap in full, the sender cuts only as metadata, the time never', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's6', notes }))
    await click(host.querySelector('[data-testid="held-notes-toggle"]'))
    const item = host.querySelector('.held-notes-item')!
    expect(item.querySelector('.held-notes-title')?.classList.contains('wn-title')).toBe(true)
    expect(item.querySelector('.held-notes-meta .wn-meta')?.textContent).toBe('CRON - Water the beds')
    expect(item.querySelector('.held-notes-meta time')?.classList.contains('wn-fixed')).toBe(true)
    // The shared disclosure, not the 16 px inline one: a phone gives it its 44 px.
    expect(host.querySelector('[data-testid="held-notes-toggle"]')?.classList.contains('wn-disclosure-inline')).toBe(false)
  })

  it('says once under the list, in plain words, when the first goes on its own, never the agents\' sentence', async () => {
    const at = Date.now() + 10 * 60_000
    const goesAt = new Date(at).toISOString()
    const why = `it goes on its own at ${goesAt}, with every note held for its target`
    await render(createElement(HeldNotesView, { sessionId: 's4', notes: notes.slice(0, 2).map((n, i) => ({ ...n, why, goesAt: new Date(at + i * 60_000).toISOString() })) }))
    expect(host.querySelector('[data-testid="held-notes-goes"]')).toBeNull()
    await click(host.querySelector('[data-testid="held-notes-toggle"]'))
    const goes = host.querySelectorAll('[data-testid="held-notes-goes"]')
    expect(goes).toHaveLength(1)
    expect(goes[0].textContent).toBe(`They go on their own ${pointInTime(at)}, unless this session's next message carries them first.`)
    expect(host.textContent).not.toContain(goesAt)
    expect(host.textContent).not.toContain('it goes on its own at')
  })

  it('one note, or a time already past, reads that way; no time, no line', () => {
    const past = new Date(Date.now() - 60_000).toISOString()
    expect(heldNotesGoesWords([{ ...notes[0], goesAt: past }])).toBe('It goes on its own in a moment, unless this session\'s next message carries it first.')
    expect(heldNotesGoesWords(notes.map(({ goesAt: _g, ...n }) => n))).toBeNull()
  })

  it('one note reads in the singular', async () => {
    await render(createElement(HeldNotesView, { sessionId: 's2', notes: notes.slice(2) }))
    expect(host.querySelector('[data-testid="held-notes-toggle"]')?.textContent).toContain('1 held message')
  })
})
