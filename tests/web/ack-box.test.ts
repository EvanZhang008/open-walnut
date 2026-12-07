/**
 * The look of a thread card on its way out (web/src/components/org/ack-box.ts, the user's pick no. 5
 * of 2026-12-05): a solid grey box with still diagonal stripes over the whole card, nothing of it
 * showing through, and one short label at its top left, "Acknowledged · <title>" for his Acknowledge
 * of a card ("Acknowledged" alone for one answer inside a card, "Followed up" for a box his words
 * from its own field read: threads_box_input), none for any other leave.
 *
 *  - the label's words, pure, and what a close draws on linkedom (tests/web/leave-motion-dom.ts);
 *  - one source: the box and its label are drawn by ackBox alone, called from fade() alone, styled in
 *    thread-close-motion.css alone, with still stripes, the ground as its colour and a one-line label;
 *    no word of the card is faded under it any more (its words keyframes are gone).
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ACK_BOX_CLASS, ACK_LABEL_CLASS, ackLabel } from '../../web/src/components/org/ack-box'
import { dom, flush, installPage, list } from './leave-motion-dom'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { document } = dom
const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'web/src')

let motion: typeof import('../../web/src/components/org/leave-motion')
let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let box: typeof import('../../web/src/components/org/ack-box')

installPage()
beforeAll(async () => {
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
  box = await import('../../web/src/components/org/ack-box')
})

describe('the label of a leaving card', () => {
  it('his Acknowledge of a card: the word and its title, one line of it', () => {
    expect(ackLabel(true, false, 'Carrot rows after the thaw')).toBe('Acknowledged · Carrot rows after the thaw')
    expect(ackLabel(true, false, '  Carrot\n rows  ')).toBe('Acknowledged · Carrot rows')
  })
  it('one answer or box inside a card, or a card with no title: the word alone', () => {
    expect(ackLabel(true, true, 'Carrot rows')).toBe('Acknowledged')
    expect(ackLabel(true, false, '')).toBe('Acknowledged')
    expect(ackLabel(true, false, null)).toBe('Acknowledged')
  })
  // 2026-12-07: his words from a box's own field are no Acknowledge, wherever the box leaves.
  it('a box his words from its own field read: "Followed up", never "Acknowledged"', () => {
    expect(ackLabel(true, true, null, true)).toBe('Followed up')
    // Only a box inside a card: a card his words took away carries no label at all (below).
    expect(ackLabel(false, false, 'Carrot rows', true)).toBeNull()
  })
  it('any other leave (a snooze, a drop, his words, one the task closed): no label', () => {
    expect(ackLabel(false, false, 'Carrot rows')).toBeNull()
    expect(ackLabel(false, true, null)).toBeNull()
  })
})

describe('what a close draws', () => {
  const copyOf = (ul: Element, id: string) => ul.querySelector(`[data-leaving-id="${id}"]`) as HTMLElement
  const close = async (prefix: string, his: 'ack' | 'snooze' | null, title = 'Pea trellis') => {
    const ul = list(3, prefix)
    const run = motion.attachLeaveMotion(ul)
    const id = `${prefix}1`
    if (his) { parts.noteOwnLeave(id, true); box.noteAcked(id, his === 'ack' ? title : null, true) }
    ul.children[1]!.remove()
    await flush()
    const copy = copyOf(ul, id)
    return { copy, layer: copy?.querySelector<HTMLElement>(`:scope > .${ACK_BOX_CLASS}`) ?? null, stop: () => run.stop() }
  }

  it('his Acknowledge: one box over the card, last in it, with its label', async () => {
    const { copy, layer, stop } = await close('ack-', 'ack')
    expect(layer, 'its box').toBeTruthy()
    expect(copy.lastElementChild, 'last in the card: it paints over every child').toBe(layer)
    expect(copy.querySelectorAll(`.${ACK_BOX_CLASS}`)).toHaveLength(1)
    expect(layer!.querySelector(`.${ACK_LABEL_CLASS}`)?.textContent).toBe('Acknowledged · Pea trellis')
    // For the eye only: a screen reader never reads it (one answer's box sits in the live row).
    expect(layer!.querySelector(`.${ACK_LABEL_CLASS}`)?.getAttribute('aria-hidden')).toBe('true')
    stop()
  })
  it('his snooze, or a card that left by itself: the box alone', async () => {
    for (const [prefix, his] of [['snz-', 'snooze'], ['agent-', null]] as const) {
      const { layer, stop } = await close(prefix, his)
      expect(layer, `${prefix} its box`).toBeTruthy()
      expect(layer!.querySelector(`.${ACK_LABEL_CLASS}`), `${prefix} no label`).toBeNull()
      stop()
    }
  })
  it('with the switch off nothing is written down', () => {
    const was = box.ackedCount()
    for (let i = 0; i < 20; i++) { box.noteAcked(`off-${i}`, 'x', false); box.noteFollowed(`off-${i}`, ['m0'], false) }
    expect(box.ackedCount()).toBe(was)
  })
  const boxClose = async (prefix: string, words: boolean) => {
    const ul = list(2, prefix)
    const card = ul.children[0] as HTMLElement
    card.textContent = ''
    const ol = document.createElement('ol')
    for (let k = 0; k < 2; k++) { const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread-entry'); li.setAttribute('data-entry', `e${k}`); li.setAttribute('data-ack-id', `m${k}`); li.textContent = `answer ${k}`; ol.appendChild(li) }
    card.appendChild(ol)
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks(`${prefix}0`, ['m0'], true)
    if (words) box.noteFollowed(`${prefix}0`, ['m0'], true)
    ol.children[0]!.remove()
    await flush()
    const copy = ol.querySelector<HTMLElement>('[data-leaving]')
    return { label: copy?.querySelector(`.${ACK_LABEL_CLASS}`)?.textContent ?? null, stop: () => run.stop() }
  }
  it('a box his words read leaves saying "Followed up"; one his Acknowledge read, "Acknowledged"', async () => {
    const followed = await boxClose('words-', true)
    expect(followed.label).toBe('Followed up')
    followed.stop()
    const acked = await boxClose('press-', false)
    expect(acked.label).toBe('Acknowledged')
    acked.stop()
  })
  it('his words are kept only as long as his own leave of the box is', () => {
    box.noteFollowed('never-left', ['m0'], true)
    expect(box.followedBox('never-left', 'm0'), 'no own leave of it: nothing kept').toBe(false)
  })
  it('his Acknowledge is kept only as long as his own leave is (no title left for a later leave)', () => {
    box.noteAcked('never-left', 'Old title', true)
    expect(box.ackedTitleOf(['never-left']), 'no own leave of it: nothing kept').toBeNull()
  })
})

// The look's one source (2026-12-05 brief: no second place that draws a leaving copy another way).
describe('one look for a leaving card', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : [p]
  })
  const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join('/')
  const all = files(SRC)
  const code = all.filter((p) => /\.(ts|tsx)$/.test(p))
  const css = all.filter((p) => p.endsWith('.css'))

  it('its class names are written in ack-box.ts alone; ackBox is called from fade() alone', () => {
    const named = code.filter((p) => /thread-leaving-(fill|label)/.test(fs.readFileSync(p, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, ''))).map(rel)
    expect(named).toEqual(['web/src/components/org/ack-box.ts'])
    const callers = code.flatMap((p) => (fs.readFileSync(p, 'utf8').match(/\backBox\(/g) ?? []).map(() => rel(p)))
    expect(callers.filter((f) => f !== 'web/src/components/org/ack-box.ts')).toEqual(['web/src/components/org/leave-motion-run.ts'])
    const run = fs.readFileSync(path.join(SRC, 'components/org/leave-motion-run.ts'), 'utf8')
    expect(run).toMatch(/export function fade\([\s\S]*?const layer = ackBox\(card\.ownerDocument, ackLabel\(his, !!g\.entry, title, !!g\.entry && followedBox\(g\.entry\.threadId, g\.entry\.ackId\)\)\);\s*card\.appendChild\(layer\);/)
  })

  it('its look is in thread-close-motion.css alone: solid, still diagonal stripes, a one-line label', () => {
    const styled = css.filter((p) => /\.thread-leaving-(fill|label)\b/.test(fs.readFileSync(p, 'utf8'))).map(rel)
    expect(styled).toEqual(['web/src/styles/thread-close-motion.css'])
    const s = fs.readFileSync(path.join(SRC, 'styles/thread-close-motion.css'), 'utf8')
    const rule = (sel: string) => s.match(new RegExp(`(?:^|\\n)${sel.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? ''
    const fill = rule('.thread-leaving-fill')
    // Opaque: the ground (the text colour mixed into the surface) is its colour and its stripes'.
    expect(fill).toMatch(/background: var\(--ack-ground\) linear-gradient\(135deg, var\(--ack-stripe\)[^;]*\) 0 0 \/ 20px 20px;/)
    expect(fill).toContain('--ack-ground: color-mix(in srgb, var(--fg) var(--ack-ground-mix), var(--bg));')
    expect(fill).toContain('--ack-stripe: color-mix(in srgb, var(--fg) var(--ack-stripe-mix), var(--ack-ground));')
    // Over the card's border and every child of it; nothing in it moves.
    expect(fill).toContain('inset: -1px;')
    expect(fill).toContain('z-index: 1;')
    expect(s).not.toMatch(/\.thread-leaving-(fill|label)[^{]*\{[^}]*(animation|transition)/)
    const label = rule('.thread-leaving-label')
    for (const d of ['white-space: nowrap;', 'overflow: hidden;', 'text-overflow: ellipsis;', 'color: var(--fg-secondary);', 'background: var(--ack-ground);']) expect(label).toContain(d)
  })

  it('nothing of the card is faded under it: the close has no words keyframes', async () => {
    const { closeFrames, closePlan } = await import('../../web/src/components/org/close-motion')
    expect(Object.keys(closeFrames(closePlan(100, 'full')!)).sort()).toEqual(['box', 'grey'])
    const run = fs.readFileSync(path.join(SRC, 'components/org/leave-motion-run.ts'), 'utf8')
    expect(run).not.toMatch(/frames\.words/)
  })
})

void document
