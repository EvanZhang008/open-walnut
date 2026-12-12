/**
 * A greyed card his list let go, drawn again in its place as its own one line (his x fold on the new
 * Threads screen's old cards, request-view-old-cards.tsx), is no swap drawn over that line (2026-12-12,
 * round 17 finding A: the copy faded out on top of its fold row and of the next card). The copy keeps its
 * own box in the flow while it fades, the line waits unseen, and the line takes its place only as the
 * copy leaves the flow (web/src/components/org/ack-stay-release.ts ownLineAfter, leave-motion.ts track).
 * A card another thread takes the place of still covers it (leave-motion-hold.test.ts). The browser
 * walk that reads every frame: tests/e2e/browser/thread-request-view-old-cards.spec.ts (the fold case).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { coverMs } from '../../web/src/components/org/close-motion'
import { dom, flush, installPage, list, page, runTimers } from './leave-motion-dom'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { document } = dom
let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let motion: typeof import('../../web/src/components/org/leave-motion')
let release: typeof import('../../web/src/components/org/ack-stay-release')

installPage()
beforeAll(async () => {
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
  release = await import('../../web/src/components/org/ack-stay-release')
})

/** React's commit of a fold: the card out, its one line drawn where it stood. */
function foldTo(ul: HTMLElement, id: string, folded = true): HTMLElement {
  const old = ul.querySelector(`[data-thread-id="${id}"]`)!
  const line = document.createElement('li') as unknown as HTMLElement
  line.setAttribute('data-testid', 'org-thread')
  line.setAttribute('data-thread-id', id)
  if (folded) line.setAttribute('data-user-folded', 'true')
  const next = old.nextSibling
  old.remove()
  ul.insertBefore(line, next)
  return line
}
const copyIn = (ul: HTMLElement) => ul.querySelector<HTMLElement>('[data-testid="thread-leaving"]')

describe('a greyed card let go into its own fold line', () => {
  it('fades in the flow, never over the line, which shows only as the copy leaves the flow', async () => {
    const ul = list(3, 'fold-')
    page.heldFrames = []
    const run = motion.attachLeaveMotion(ul)
    release.noteReleased(['fold-1'])
    const line = foldTo(ul, 'fold-1')
    await flush()
    const copy = copyIn(ul)!
    expect(copy, 'the copy of the greyed card').toBeTruthy()
    expect(copy.hasAttribute(parts.COVERS_ATTR), 'no copy drawn over the line').toBe(false)
    expect(copy.style.position, 'its own box in the flow').not.toBe('absolute')
    expect(line.style.display, 'the line waits unseen while the copy fades').toBe('none')
    expect(copy.nextElementSibling).toBe(line)
    // Faint (the cover): the copy leaves the flow and the line takes its place.
    await runTimers((ms) => ms === coverMs())
    expect(line.style.display || '', 'the line shows as the copy leaves the flow').toBe('')
    expect(copy.style.position).toBe('absolute')
    run.stop()
  })

  it('the rule reads its own thread drawn as a line only: another card after it is the swap it was', () => {
    const ul = list(2, 'own-')
    const node = ul.children[0] as unknown as HTMLElement
    const other = ul.children[1] as unknown as HTMLElement
    expect(release.ownLineAfter(node, ['own-0'])).toBeNull()
    other.setAttribute('data-user-folded', 'true')
    expect(release.ownLineAfter(node, ['own-0']), 'another thread\'s line').toBeNull()
    other.setAttribute('data-thread-id', 'own-0')
    expect(release.ownLineAfter(node, ['own-0'])).toBe(other)
    other.removeAttribute('data-user-folded')
    expect(release.ownLineAfter(node, ['own-0']), 'its card drawn again whole is no line').toBeNull()
  })
})
