/**
 * Nothing of a change of the view is held in the page (web/src/components/org/leave-motion.ts,
 * leave-motion-parts.ts viewChange; experiment threads_close_motion), on linkedom
 * (tests/web/leave-motion-dom.ts).
 *
 * The motion puts back nodes React removed: a card on its way out (it fades, or stays as its line),
 * and what React removes around such a copy (its group, empty once its last card left). Measured in a
 * browser before this rule: a card another closed stayed as its line, he folded its group, and the
 * whole removed list was put back around the line, 14,838 px of a folded group for as long as the
 * line stayed (tests/e2e/browser/thread-fold-stay.spec.ts); a switch to the Tree did the same.
 *
 * One rule for every such removal, whatever control made it: what React removed that still holds a
 * live card, or that follows his click outside every card, is never put back, and every copy in it
 * goes with it at once. Each container a list is made of is removed here around each kind of copy
 * (CONTAINERS x COPIES): a new way of changing the view removes one of these, or a new one that
 * holds cards, and is covered by the same rule with no line of its own.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dom, flush, frames, installPage, page } from './leave-motion-dom'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { window, document } = dom

installPage()
// Read once, at the top (tests/web/before-all-cold-import-ratchet.test.ts): the run touches the page only when it is attached.
const motion = await import('../../web/src/components/org/leave-motion')
beforeEach(() => { page.heldFrames = [] })

const card = (id: string): HTMLElement => {
  const li = document.createElement('li')
  li.setAttribute('data-testid', 'org-thread')
  li.setAttribute('data-thread-id', id)
  li.textContent = `card ${id}`
  return li as unknown as HTMLElement
}

interface Drawn { root: HTMLElement; groups: HTMLElement; section: HTMLElement; head: HTMLElement; ul: HTMLElement }

/** A list's root as the Threads list draws it: the groups, one group with its head and `n` cards, and a second group. */
function listOf(n: number, prefix: string): Drawn {
  const root = document.createElement('div')
  const groups = document.createElement('div')
  groups.setAttribute('data-testid', 'org-thread-groups')
  const group = (name: string, ids: string[]) => {
    const section = document.createElement('section')
    section.setAttribute('data-group', name)
    const head = document.createElement('button')
    head.setAttribute('aria-expanded', 'true')
    const ul = document.createElement('ul')
    for (const id of ids) ul.appendChild(card(id))
    section.append(head, ul)
    groups.appendChild(section)
    return { section: section as unknown as HTMLElement, head: head as unknown as HTMLElement, ul: ul as unknown as HTMLElement }
  }
  const first = group('review', Array.from({ length: n }, (_, i) => `${prefix}${i}`))
  group('progress', [`${prefix}p0`, `${prefix}p1`])
  root.appendChild(groups)
  document.getElementById('app')!.appendChild(root)
  return { root: root as unknown as HTMLElement, groups: groups as unknown as HTMLElement, ...first }
}

const kept = (root: Element) => root.querySelectorAll('[data-leaving], [data-testid="thread-leaving"]').length

/** The kinds of copy the motion keeps in a list: `stays` says where the node took the card. */
const COPIES = [
  { name: 'a card that fades where it stood', stays: false },
  { name: 'a card another closed, staying as its line', stays: true },
] as const

/** Every container a list is made of: what a fold, a filter or another view takes out. */
const CONTAINERS: ReadonlyArray<{ name: string; of: (d: Drawn) => HTMLElement }> = [
  { name: 'the list of a group (its fold)', of: (d) => d.ul },
  { name: 'a group whole (a filter, a group no longer drawn)', of: (d) => d.section },
  { name: 'every group (another view drawn in the root)', of: (d) => d.groups },
]

describe('nothing of a change of the view is held in the page', () => {
  for (const copy of COPIES) for (const c of CONTAINERS) {
    it(`${c.name} removed around ${copy.name}: not put back, the copy gone with it`, async () => {
      const d = listOf(4, `v${COPIES.indexOf(copy)}${CONTAINERS.indexOf(c)}-`)
      const run = motion.attachLeaveMotion(d.root, copy.stays ? { went: () => ({ word: 'Closed' }) } : {})
      d.ul.children[1]!.remove()
      await flush()
      expect(kept(d.root), 'the card is kept where it stood').toBe(1)
      if (copy.stays) expect(d.root.querySelector('[data-leaving][data-ack-stay]'), 'as a stay').toBeTruthy()
      expect(run.busy()).toBe(true)

      // React removes the container with the live cards still in it.
      const gone = c.of(d)
      gone.remove()
      await flush()
      await frames(2)
      expect(gone.isConnected, 'what React removed stays removed').toBe(false)
      expect(kept(d.root), 'nothing the motion keeps is left in the root').toBe(0)
      expect(run.busy(), 'the run holds no copy').toBe(false)
      run.stop()
      d.root.remove()
    })
  }

  it('a group removed with its one live card and a copy that stays: the copy goes at once, the group is put back for the live card alone', async () => {
    const d = listOf(2, 'vo-')
    const run = motion.attachLeaveMotion(d.root, { went: () => ({ word: 'Closed' }) })
    d.ul.children[0]!.remove()
    await flush()
    expect(d.root.querySelector('[data-leaving][data-ack-stay]'), 'the first card stays as its line').toBeTruthy()
    // React drops the group with its last live card in it (no click of his).
    d.section.remove()
    await flush()
    await frames(2)
    expect(d.root.querySelector('[data-leaving-id="vo-0"]'), 'the line went with the group').toBeNull()
    // The group is back as the copy of its one live card, which stays as its own line now (another closed it too).
    expect(d.section.isConnected).toBe(true)
    expect(d.section.hasAttribute('data-leaving')).toBe(true)
    expect(Array.from(d.section.querySelectorAll('li')).map((li) => li.getAttribute('data-leaving-id')), 'only the card that went with it is in it').toEqual(['vo-1'])
    run.stop()
    d.root.remove()
  })

  it('a group with no card left but copies, removed right after his click outside every card: not put back', async () => {
    const d = listOf(1, 'vc-')
    const run = motion.attachLeaveMotion(d.root, { went: () => ({ word: 'Closed' }) })
    d.ul.children[0]!.remove()
    await flush()
    expect(kept(d.root)).toBe(1)
    // His press on the group's head: a click outside every card, then React removes the list.
    d.head.dispatchEvent(new window.Event('click', { bubbles: true }))
    d.ul.remove()
    await flush()
    await frames(2)
    expect(d.ul.isConnected).toBe(false)
    expect(kept(d.root)).toBe(0)
    expect(run.busy()).toBe(false)
    run.stop()
    d.root.remove()
  })

  it('what React removes around a copy and nothing else (its group, empty now) is still put back with it', async () => {
    // His last press was a key: no click of his outside a card (the test before left one).
    document.dispatchEvent(new window.Event('keydown'))
    const d = listOf(1, 'va-')
    const run = motion.attachLeaveMotion(d.root, { went: () => ({ word: 'Closed' }) })
    d.ul.children[0]!.remove()
    await flush()
    // React drops the group whose last card left.
    d.section.remove()
    await flush()
    expect(d.section.isConnected, 'the group is held around its copy').toBe(true)
    expect(d.section.querySelector('[data-ack-stay]'), 'the copy stays in it').toBeTruthy()
    expect(run.busy()).toBe(true)
    run.stop()
    d.root.remove()
  })
})
