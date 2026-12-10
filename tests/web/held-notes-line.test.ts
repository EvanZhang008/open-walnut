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

import { HeldNotesView, heldNotesWords } from '../../web/src/components/sessions/HeldNotesLine'
import type { HeldNote } from '../../web/src/api/held-notes'

const LONG = 'Alex: tomorrow 9am Efficiency Offsite, first session on capacity, then the review of the fleet plan for the 12/15 cut, all in the big room'
const notes: HeldNote[] = [
  { key: 'quiet-note:a', mid: 'm1', title: LONG, from: 'CRON - Monitor Slack', by: 'script', at: '2026-12-10T04:22:00.000Z' },
  { key: 'quiet-note:a', mid: 'm2', title: 'Sam: the old alert topic is being turned off, the batch cluster next Mon-Tue', from: 'CRON - Monitor Slack', by: 'script', at: '2026-12-10T05:10:00.000Z' },
  { key: 'quiet-note:a', mid: 'm3', title: 'Sam wrote the handover note in DOC-1234', from: 'CRON - Monitor Slack', by: 'script', at: '2026-12-10T06:01:00.000Z' },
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
beforeEach(() => {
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
    expect(heldNotesWords(3)).toBe('3 notes wait for this session\'s next message')
    expect(heldNotesWords(1)).toBe('1 note waits for this session\'s next message')
  })

  it('draws nothing when nothing waits', async () => {
    await render(createElement(HeldNotesView, { notes: [] }))
    expect(host.querySelector('[data-testid="held-notes-line"]')).toBeNull()
  })

  it('folded by default; a click lists each title in full with its sender and time; a second click folds it', async () => {
    await render(createElement(HeldNotesView, { notes }))
    const toggle = host.querySelector('[data-testid="held-notes-toggle"]')
    expect(toggle?.textContent).toContain('3 notes wait for this session\'s next message')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(host.querySelector('[data-testid="held-notes-list"]')).toBeNull()

    await click(toggle)
    const items = [...host.querySelectorAll('.held-notes-item')]
    expect(items).toHaveLength(3)
    expect(items[0].querySelector('.held-notes-title')?.textContent).toBe(LONG)
    expect(items[0].querySelector('.held-notes-meta')?.textContent).toContain('CRON - Monitor Slack')
    expect(items[0].querySelector('time')?.getAttribute('dateTime') ?? items[0].querySelector('time')?.getAttribute('datetime')).toBe('2026-12-10T04:22:00.000Z')
    expect(host.querySelector('[data-testid="held-notes-toggle"]')?.getAttribute('aria-expanded')).toBe('true')

    await click(host.querySelector('[data-testid="held-notes-toggle"]'))
    expect(host.querySelector('[data-testid="held-notes-list"]')).toBeNull()
  })

  it('one note reads in the singular', async () => {
    await render(createElement(HeldNotesView, { notes: notes.slice(2) }))
    expect(host.querySelector('[data-testid="held-notes-toggle"]')?.textContent).toContain('1 note waits for this session\'s next message')
  })
})
