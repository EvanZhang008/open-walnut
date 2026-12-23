/**
 * Guard: every Threads card says where its thread came from (web/src/components/org/thread-origin.ts;
 * 2026-11-23, the user, on a leader's Threads holding the threads of the tasks below it: each thread
 * must say whether it is this task's own or which task it came from, "those are two different
 * things"). The card he looked at read "Opened by <its own title>", and one filed from his own
 * message said nothing at all.
 *
 *  - The words: this task's own reads "You asked this task" (his message) or "Opened by this task"
 *    (its agent's first post), never the node's name, which a task below could share in look; a
 *    thread of a task below reads "From <that task>", however deep that task is.
 *  - The filter by origin (ThreadOriginFilter.tsx; the user: "there can be a filter by ... by
 *    default, at least all"): All, This task, then each task below with a thread in the list, each
 *    counting what the view lists for him; none when every thread is the node's own; a kept pick
 *    whose task left the list reads All.
 *  - The class: every web file that draws a thread card's head or its ask card (found from the
 *    source, as thread-badge.test.ts finds them) reads its line through threadOrigin and draws it as
 *    the one `org-thread-from` piece, so a new kind of card cannot come without one.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { FROM_BELOW, ORIGIN_ALL, ORIGIN_GONE, ORIGIN_OWN, fromOrigin, originChoices, pickBrings, shownOrigin, threadOrigin } from '../../web/src/components/org/thread-origin'

const ORG = join(__dirname, '..', '..', 'web', 'src', 'components', 'org')
const AT = '2026-11-23T10:00:00.000Z'

describe('where a thread came from', () => {
  it('a thread filed from his message is this task\'s own, asked by him', () => {
    const o = threadOrigin({}, 'Garden plan')
    expect(o).toMatchObject({ from: 'own', opened: 'you', words: 'You asked this task' })
    // The node's name only in the hover, never as the line itself.
    expect(o.words).not.toContain('Garden plan')
    expect(o.hover).toContain('Garden plan')
  })

  it('a thread its agent opened is this task\'s own, opened by it', () => {
    const o = threadOrigin({ opener: { text: 'The vendor wrote', at: AT, from: 'mail', by: 'task:t-1' } }, 'Garden plan')
    expect(o).toMatchObject({ from: 'own', opened: 'task', words: 'Opened by this task' })
    expect(o.hover).toMatch(/^Opened by this task .*Garden plan/)
    // An opener he wrote himself reads as his.
    expect(threadOrigin({ opener: { text: 'x', at: AT, from: 'node', by: 'human' } }, 'Garden plan').words).toBe('You asked this task')
    // Moved here from another node: neither his ask to this task nor this task's own post.
    expect(threadOrigin({ movedFrom: { task: 'vp-1', title: 'Home VP', at: AT, by: 'task:vp-1' } }, 'Garden plan').words).toBe('Moved here from Home VP')
  })

  it('a thread of a task below names that task, whoever opened it there', () => {
    for (const opener of [undefined, { text: 'x', at: AT, from: 'node', by: 'task:child' }]) {
      const o = threadOrigin({ owner: { task_id: 'child', title: 'Soil test' }, ...(opener ? { opener } : {}) }, 'Garden plan')
      expect(o).toMatchObject({ from: 'below', taskId: 'child', title: 'Soil test', words: `${FROM_BELOW} Soil test` })
      expect(o.hover).toContain('Garden plan')
    }
  })

  it('a task two levels down is named as itself (the task holding the thread)', () => {
    const o = threadOrigin({ owner: { task_id: 'grandchild', title: 'Order seeds' } }, 'Garden plan')
    expect(o).toMatchObject({ from: 'below', taskId: 'grandchild', words: 'From Order seeds' })
  })

  it('a task below with a blank title still reads as below', () => {
    expect(threadOrigin({ owner: { task_id: 'child', title: '  ' } }, 'Garden plan')).toMatchObject({ from: 'below', words: 'From a task below', found: false })
  })

  it('a task below the server could not read (its id for a title) reads as below, never its id, and opens nothing', () => {
    const o = threadOrigin({ owner: { task_id: 'mx1a2b3c-4d5e', title: 'mx1a2b3c-4d5e' } }, 'Garden plan')
    expect(o).toMatchObject({ from: 'below', words: 'From a task below', found: false })
    expect(o.hover).not.toContain('mx1a2b3c')
    expect(threadOrigin({ owner: { task_id: 'child', title: 'Soil test' } }, 'Garden plan')).toMatchObject({ found: true })
  })

  it('the filter offers All, This task and each task below, counting what the view lists for him', () => {
    const threads = [
      { id: 'a', owner: { task_id: 'child', title: 'Soil test' } },
      { id: 'b' },
      { id: 'c', owner: { task_id: 'grandchild', title: 'Order seeds' } },
      { id: 'd', owner: { task_id: 'child', title: 'Soil test' } },
      { id: 'e', opener: { text: 'x', at: AT, from: 'mail', by: 'task:t-1' } },
    ]
    const listed = new Set(['a', 'b', 'c', 'd'])
    const choices = originChoices(threads, listed)!
    expect(choices.map((c) => [c.id, c.label, c.count])).toEqual([
      [ORIGIN_ALL, 'All', 4], [ORIGIN_OWN, 'This task', 1], ['child', 'Soil test', 2], ['grandchild', 'Order seeds', 1],
    ])
    expect(threads.filter((t) => fromOrigin(t, 'child')).map((t) => t.id)).toEqual(['a', 'd'])
    expect(threads.filter((t) => fromOrigin(t, ORIGIN_OWN)).map((t) => t.id)).toEqual(['b', 'e'])
    expect(threads.filter((t) => fromOrigin(t, ORIGIN_ALL))).toHaveLength(5)
  })

  it('every task below it cannot read is one choice, never two chips alike nor an id', () => {
    const threads = [
      { id: 'a', owner: { task_id: 'child', title: 'Soil test' } },
      { id: 'g1', owner: { task_id: 'mx9gone-0001', title: 'mx9gone-0001' } },
      { id: 'g2', owner: { task_id: 'mx9gone-0002', title: 'mx9gone-0002' } },
      { id: 'g3', owner: { task_id: 'mx9gone-0003', title: '  ' } },
    ]
    const choices = originChoices(threads, new Set(['a', 'g1', 'g2', 'g3']))!
    expect(choices.map((c) => [c.id, c.label, c.count])).toEqual([
      [ORIGIN_ALL, 'All', 4], [ORIGIN_OWN, 'This task', 0], ['child', 'Soil test', 1], [ORIGIN_GONE, 'A task below', 3],
    ])
    for (const c of choices) expect(`${c.label} ${c.hover}`).not.toMatch(/mx9gone/)
    expect(threads.filter((t) => fromOrigin(t, ORIGIN_GONE)).map((t) => t.id)).toEqual(['g1', 'g2', 'g3'])
    expect(threads.filter((t) => fromOrigin(t, 'child')).map((t) => t.id)).toEqual(['a'])
    // A kept pick of one such task's id is no longer offered: All.
    expect(shownOrigin('mx9gone-0001', choices)).toBe(ORIGIN_ALL)
    expect(pickBrings(threads, ORIGIN_GONE, 'child')).toEqual(['a'])
  })

  it('no filter when every thread is the node\'s own; a pick no longer offered reads All', () => {
    expect(originChoices([{ id: 'b' }, { id: 'e', opener: { text: 'x', at: AT, from: 'node', by: 'agent' } }], new Set(['b']))).toBeNull()
    const choices = originChoices([{ id: 'a', owner: { task_id: 'child', title: 'Soil test' } }], new Set(['a']))
    expect(shownOrigin('child', choices)).toBe('child')
    expect(shownOrigin(ORIGIN_OWN, choices)).toBe(ORIGIN_OWN)
    expect(shownOrigin('gone-task', choices)).toBe(ORIGIN_ALL)
    expect(shownOrigin('child', null)).toBe(ORIGIN_ALL)
  })

  it('a pick draws at once only the cards the pick before it hid; a card it showed (one held as new) is not among them', () => {
    const list = [
      { id: 'th-own-a' },
      { id: 'th-own-new' },
      { id: 'th-bed', owner: { task_id: 'bed', title: 'Raised bed' } },
      { id: 'th-pond', owner: { task_id: 'pond', title: 'Pond pump' } },
    ]
    // All to This task, or one task to All: what All showed was in view; only the hidden ones come.
    expect(pickBrings(list, ORIGIN_ALL, ORIGIN_OWN)).toEqual([])
    expect(pickBrings(list, ORIGIN_OWN, ORIGIN_ALL)).toEqual(['th-bed', 'th-pond'])
    expect(pickBrings(list, 'bed', ORIGIN_ALL)).toEqual(['th-own-a', 'th-own-new', 'th-pond'])
    // This task to one task: that task's cards; and back: the own cards, the other task's never.
    expect(pickBrings(list, ORIGIN_OWN, 'bed')).toEqual(['th-bed'])
    expect(pickBrings(list, 'bed', ORIGIN_OWN)).toEqual(['th-own-a', 'th-own-new'])
    // The same pick again brings nothing: a card waiting as new under it stays waiting.
    for (const p of [ORIGIN_ALL, ORIGIN_OWN, 'bed']) expect(pickBrings(list, p, p)).toEqual([])
  })

  it('a card of a task below names its task only through its origin: never the id of a task it cannot read', () => {
    const src = readFileSync(join(ORG, 'PoppedThreadCard.tsx'), 'utf8')
    // The one owner.title left is the link of a task it could read (origin.found).
    expect(src.match(/owner\.title/g) ?? []).toHaveLength(1)
    expect(src).toMatch(/origin\.from === 'below' && !origin\.found[\s\S]{0,300}\{owner\.title\}<\/button>/)
  })

  it('every card file draws its origin line through threadOrigin', () => {
    const cards = readdirSync(ORG).filter((f) => f.endsWith('.tsx')).map((f) => ({ f, src: readFileSync(join(ORG, f), 'utf8') }))
      // The class: a component that draws a thread card's head or its ask card (found from the source).
      .filter(({ src }) => /data-testid="org-thread-head"|testId="org-thread-popped"/.test(src))
    expect(cards.map((c) => c.f).sort()).toEqual(['OrgThreads.tsx', 'PoppedThreadCard.tsx'])
    for (const { f, src } of cards) {
      expect(src, `${f}: reads its origin through threadOrigin`).toMatch(/threadOrigin\(t, name(?:, elsewhere)?\)/)
      expect(src, `${f}: draws the one origin piece`).toMatch(/data-testid="org-thread-from" data-origin=\{origin\.from\} title=\{origin\.hover\}/)
      expect(src, `${f}: an origin wording of its own`).not.toMatch(/Opened by \{name\}|`Opened by \$\{name\}`/)
    }
  })
})
