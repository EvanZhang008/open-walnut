/**
 * A pass of the chat's render window keeps the reader's row on screen (useWindowEnd.ts `focus`,
 * render-window.ts `bound`). While a change of the box's size waits for the line anchor, the row at
 * the box's top is not the reader's: the pass takes the row of the line the anchor puts back
 * (useLineAnchor.ts `keptRow`; tests/web/line-anchor-kept-row.test.ts). A row a jump or a restore
 * asked for still goes first.
 *
 * 2026-12-20, Chromium, the heavy Home: the exit of full screen and an older page's pass in one
 * frame; the pass kept the row the narrow column showed at full screen's scrollTop and dropped the
 * reader's, 37892 px off.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { useWindowEnd } = await import('../../web/src/components/sessions/useWindowEnd')

const ROWS = Array.from({ length: 40 }, (_, i) => ({ role: 'user' as const, text: `row ${i}`, timestamp: '', msgId: `m${i}` }))
let focusRead: Array<number | null> = []
let api: ReturnType<typeof useWindowEnd> | null = null

function Harness({ kept }: { kept: string | null }) {
  const [, setTruncationOffset] = useState(0)
  const containerRef = useRef<HTMLElement | null>(null)
  const isAtBottom = useRef(false)
  const lastScrollAt = useRef(0)
  const ignoreScrollUntil = useRef(0)
  const end = useWindowEnd({ sessionId: 's1', on: true, containerRef, isAtBottom, lastScrollAt, ignoreScrollUntil, quietMs: 150, setTruncationOffset, onLiveEnd: () => {}, keptRow: () => kept })
  end.setShown(ROWS)
  api = end
  const bound = end.boundFor({ bounded: true, messages: ROWS, turnLimit: 10, resolvedSkips: [], keepAbove: false, tailLive: false, runRow: () => false })
  focusRead.push(bound?.focus() ?? null)
  return null
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  focusRead = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

describe('the reader\'s row in a pass of the window', () => {
  it('a change of size the line anchor has not handled: the row of its line', async () => {
    await act(async () => { root!.render(createElement(Harness, { kept: 'm23' })) })
    expect(focusRead.at(-1)).toBe(23)
  })

  it('a row a jump or a restore asked for goes first', async () => {
    await act(async () => { root!.render(createElement(Harness, { kept: 'm23' })) })
    await act(async () => { api!.showRows(5, 5) })
    expect(focusRead.at(-1)).toBe(5)
  })

  it('control: no line kept, and no box drawn: no row', async () => {
    await act(async () => { root!.render(createElement(Harness, { kept: null })) })
    expect(focusRead.at(-1)).toBeNull()
  })

  it('the chat gives its window the line anchor\'s row', () => {
    const chat = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    const call = /const windowEnd = useWindowEnd\(\{([\s\S]*?)\n {2}\}\);/.exec(chat)?.[1]
    expect(call).toBeDefined()
    expect(call).toMatch(/\bkeptRow: \(\) => lineAnchor\.keptRow\(\),/)
  })
})
