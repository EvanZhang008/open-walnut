/**
 * The card shapes and the place reader the one-reply-place guards share
 * (tests/web/thread-card-one-reply-place.cases.ts walks ThreadItem; thread-card-one-reply-place-surfaces.test.ts
 * walks the chat card and a task's own Threads pane). Invented garden data; plain DOM reads, no web module.
 *
 * A place counts only where he can use it now (2026-12-18 review, finding 1: a greyed card's fields were
 * all counted, inert and hidden ones too): not inert or hidden, not taken out of the keyboard's way, and on
 * a greyed card marked live, by the class rules the stay's sheets use (stayHides; the guard reads the sheets).
 */

export const NOW = Date.parse('2026-12-17T12:00:00.000Z')
export const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
export const ID = 'th-0c1d2e3f4a01'
export const TASK = 'task-mulch-1'
export const SESSION = 'sess-mulch-1'
export const BELOW = 'task-bed-2'
export const ASK_ID = 'ask-mulch-1'
export const ASK = 'Mulch the roses now, or after the rain?'
export const OPTIONS = [{ id: 'now', label: 'Mulch now', recommended: true }, { id: 'rain', label: 'After the rain' }]

export const mine = (id: string, minAgo: number, text: string, answer?: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  ({ id, at: at(minAgo), text, via: 'follow-up', ...more, ...(answer ? { answer: { at: at(minAgo - 3), ...answer } } : {}) })
const answered = mine('tm-0c1d2e3f4a01', 30, 'How thick a layer?', { text: 'Five centimetres, clear of the stems.' })
const answeredRead = mine('tm-0c1d2e3f4a02', 50, 'Which bark?', { text: 'Pine bark, the coarse kind.' }, { readAt: at(40) })
const needs = { state: 'needs', needsAt: at(10) }

/** Every card shape: its thread, whether its task holds the ask, and whether its words are for him at all. */
export const SHAPES: Record<string, { thread: Record<string, unknown>; asks?: boolean }> = {
  answer: { thread: { state: 'answered', messages: [answered] } },
  interimAnswer: { thread: { state: 'answered', messages: [mine('tm-0c1d2e3f4a03', 30, 'How thick a layer?', { text: 'Five centimetres.', part: true }, { readsNothing: true })] } },
  holding: { thread: { state: 'working', messages: [mine('tm-0c1d2e3f4a04', 30, 'Is the bark here yet?', { text: 'Still waiting on the delivery.', interim: true })] } },
  waiting: { thread: { state: 'pending', messages: [mine('tm-0c1d2e3f4a05', 20, 'Is the bark here yet?')] } },
  update: { thread: { state: 'answered', reply: 'The bark is delivered and spread.', replyIs: 'reply', replyAt: at(5), messages: [mine('tm-0c1d2e3f4a06', 30, 'Thanks')] } },
  opener: { thread: { state: 'answered', messages: [], opener: { text: 'The roses need mulch before the frost.', at: at(30) } } },
  several: { thread: { state: 'answered', reply: 'The bark is delivered and spread.', replyIs: 'reply', replyAt: at(5), messages: [answered] } },
  // Two replies he has not read, as a turn files them (each a part of its reply): what a stored compact combines.
  twoAnswers: { thread: { state: 'answered', messages: [
    mine('tm-0c1d2e3f4a08', 30, 'How thick a layer?', { text: 'Five centimetres, clear of the stems.', part: true }, { via: 'chat', readsNothing: true }),
    mine('tm-0c1d2e3f4a09', 25, 'And for the hedge?', { text: 'Three centimetres under the hedge.', part: true }, { via: 'chat', readsNothing: true }),
  ] } },
  boxFollowUp: { thread: { state: 'answered', messages: [answeredRead, mine('tm-0c1d2e3f4a07', 20, 'And under the hedge?', { text: 'The same layer there.' }, { re: answeredRead.id })] } },
  earlierOnly: { thread: { state: 'answered', messages: [answeredRead] } },
  closed: { thread: { state: 'answered', closed: { at: at(1), by: 'node', why: 'done' }, messages: [answered] } },
  needs: { thread: { ...needs, ask: ASK, options: OPTIONS, messages: [answered] } },
  needsNoDecision: { thread: { ...needs, reply: 'Shall I order more bark?', replyIs: 'reply', replyAt: at(10), messages: [answered] } },
  // A decision beside each other box mix (2026-12-19, QA: a needs card drew an answer box's field and the
  // decision's both): an answer he has not read, his question still waiting, the node's update, two answers.
  // The decision is asked after the summary was written (askedAfterSummary), so it is a box apart.
  needsAnswer: { thread: { ...needs, ask: ASK, options: OPTIONS, reply: 'Five centimetres, clear of the stems.', replyIs: 'reply', replyAt: at(27), messages: [answered] } },
  needsWaiting: { thread: { ...needs, ask: ASK, options: OPTIONS, messages: [mine('tm-0c1d2e3f4a0a', 20, 'Is the bark here yet?')] } },
  needsUpdate: { thread: { ...needs, ask: ASK, options: OPTIONS, reply: 'The bark is delivered and spread.', replyIs: 'reply', replyAt: at(15), messages: [mine('tm-0c1d2e3f4a0b', 30, 'Thanks')] } },
  needsSeveral: { thread: { ...needs, ask: ASK, options: OPTIONS, reply: 'Three centimetres under the hedge.', replyIs: 'reply', replyAt: at(27), messages: [
    mine('tm-0c1d2e3f4a0c', 40, 'How thick a layer?', { text: 'Five centimetres, clear of the stems.' }),
    mine('tm-0c1d2e3f4a0d', 30, 'And for the hedge?', { text: 'Three centimetres under the hedge.' }),
  ] } },
  // A thread holding its task's ask stands in needs, its own state kept in `was` (core/org/thread-report-ask.ts withHeldAsk).
  held: { thread: { ...needs, heldAsk: { id: ASK_ID, ask: ASK, was: 'answered' }, messages: [answered] }, asks: true },
  behind: { thread: { ...needs, heldAsk: { id: ASK_ID, ask: ASK, was: 'working' }, messages: [answered] } },
  letter: { thread: { ...needs, letter: { id: 'letter-mulch-1', task: TASK, options: [{ id: 'now', label: 'Mulch now' }, { id: 'rain', label: 'After the rain' }] }, messages: [answered] } },
  choice: { thread: { ...needs, choice: { board: 'board-mulch', id: 'choice-mulch-1', options: [{ value: 'now', label: 'Mulch now' }, { value: 'rain', label: 'After the rain' }] }, messages: [answered] } },
  asked: { thread: { state: 'answered', askedIn: { task: 'task-hedge-3', title: 'Trim the hedge', ask: 'Before or after the mulch?', via: 'owner' }, messages: [answered] } },
  known: { thread: { state: 'pending', ackedAt: at(2), messages: [answered] } },
}

/** The thread of `shape` as its list serves it (no way of drawing applied). */
export function baseThread(shape: string): Record<string, unknown> {
  return { id: ID, title: 'Mulch for the roses', titled: true, createdAt: at(90), updatedAt: at(5), ...SHAPES[shape]!.thread }
}

/** The task that owns the threads: its session takes words; `asks`: it holds the ask a `held` card shows. */
export function owner(asks: boolean) {
  return {
    id: TASK, title: 'Roses', phase: 'AGENT_COMPLETE', session_id: SESSION, threads_on: true,
    user_status: { state: asks ? 'needs' : 'working', actions: asks ? [{ kind: 'ask', id: ASK_ID, summary: ASK, at: at(10), options: OPTIONS }] : [] },
  } as never
}

export const inside = (el: Element, sel: string) => Array.from(el.querySelectorAll(sel))

/**
 * What a greyed card hides, by the class rules the stay's sheets use (this DOM has no CSS): every part of
 * its answer row and the parts named here (thread-ack-stay.css "What he could do on it is gone"; org-threads.css
 * each part of a greyed card's row), and in a box greyed alone its choices (thread-ack-stay.css). Brought back:
 * a field marked live in the row (thread-ack-stay.css "Its one reply place stays") or the card's one field at
 * its end (thread-card-boxes.css). The guard reads the sheets, so a rule changed there fails until this is too.
 */
export const HIDES_WHOLE = '.org-thread-actions, .ask-card-answer, .org-thread-box-end, .org-thread-follow, .org-thread-close, .ask-card-close'
export const SHOWS_WHOLE = ':is(.org-thread-actions, .ask-card-answer) > :is(.org-thread-follow, .org-answer-words, .org-thread-reopen, .org-thread-no-session)[data-stay-live], .org-thread > .org-thread-follow.is-card-field[data-stay-live]'
export const HIDES_BOX = '.org-thread-entry-ack, .org-thread-box-menu, .org-thread-box-choices'
/** Hidden on a greyed card or box as the stay draws it: inside a part it hides, and not inside a part it brings back. */
export function stayHides(el: Element): boolean {
  if (el.closest('.thread-stay-under')) return true
  const whole = el.closest('.org-thread[data-ack-stay]')
  if (whole) {
    const hid = el.closest(HIDES_WHOLE)
    if (hid && whole.contains(hid) && !el.closest(SHOWS_WHOLE)) return true
  }
  const box = el.closest('[data-ack-stay-box]')
  if (box) { const hid = el.closest(HIDES_BOX); if (hid && box.contains(hid)) return true }
  return false
}
/**
 * A place he can use now: drawn (no hidden or inert part around it, in the accessibility tree), not taken out
 * of the keyboard's way (stay-label.tsx quietControls: tabindex -1, aria-disabled), and on a greyed card or box
 * marked live or in an answer still his to read, as the stay's pointer rule reads it (thread-ack-stay.css:
 * everything else takes no pointer).
 */
export function usable(el: Element): boolean {
  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  if ((el as HTMLButtonElement).disabled || el.getAttribute('tabindex') === '-1' || el.closest('[aria-disabled="true"]')) return false
  if (el.closest('.org-thread[data-ack-stay], [data-ack-stay-box]') && ((!el.closest('[data-stay-live]') && !el.matches('[data-ack-stay-box] [data-needs-him] *')) || el.closest('[data-stay-quiet]'))) return false
  return !stayHides(el)
}
/** The fields he can type in now under `el`. */
export const fieldsIn = (el: Element) => inside(el, 'textarea').filter(usable)

/** The places to reply a drawn thread card has, read off the screen: only those he can use. */
export function placesIn(card: Element) {
  const boxes = inside(card, '[data-testid="org-thread-entry"]:not([data-kind="decision"])')
  const perBox = boxes.map((b) => fieldsIn(b).length)
  const inABox = new Set(boxes.flatMap((b) => fieldsIn(b)))
  const cardFields = fieldsIn(card).filter((x) => !inABox.has(x))
  // A letter's or a Board choice's own answer, drawn whether or not it has a field (a letter gone: its own word for it);
  // a card whose task has no session to take words: why, and the task to open (thread-card-answer.tsx NoSessionReply).
  const answers = inside(card, '[data-testid="org-thread-letter"], [data-testid="org-thread-letter-gone"], [data-testid="org-thread-choice"], [data-testid="org-thread-no-session"]')
    .filter((a) => !a.querySelector('textarea') && !stayHides(a) && !a.closest('[inert], [hidden], [aria-hidden="true"]'))
  const reopen = inside(card, '[data-testid="org-thread-reopen"]').filter(usable).length
  const follow = inside(card, '[data-testid="org-thread-follow-input"]').filter((x) => !x.closest('[data-kind="decision"]') && usable(x)).length
  const fields = fieldsIn(card)
  // The card's one field at its end and where its send files now: the node's own card's (threads_box_input,
  // thread-card-field.tsx), or a task below's card's own field (PoppedThreadCard.tsx), one per card keyed by its thread.
  const cardField = inside(card, '.org-thread-follow.is-card-field textarea, textarea[data-testid="org-thread-popped-input"]').filter((x) => usable(x) && !x.closest('[data-kind="decision"]'))
  const filesUnder = cardField[0]?.closest('[data-files-under]')?.getAttribute('data-files-under') ?? null
  const drew = [
    ...(card.querySelector('[data-entry$=":below"]') ? ['part'] : []),
    ...(card.querySelector('[data-combined]') ? ['combined'] : []),
    ...(card.querySelector('[data-testid="org-thread-live"], .org-thread-box [data-live]') || /Spreading the bark now/.test(card.textContent ?? '') ? ['live'] : []),
    ...(card.querySelector('[data-testid="org-thread-history"]') ? ['earlier'] : []),
  ]
  return {
    // `fields`: every field he can type in on the card, a box's, the decision's and the card's own alike.
    // A letter's or a choice's answer with no field of its own is a place only on a card with no field at all: beside the card's field it is that field's decision.
    drew, perBox, boxFields: perBox.reduce((a, b) => a + b, 0), own: cardFields.length + (fields.length ? 0 : answers.length) + reopen, follow, fields: fields.length,
    cardField: cardField.length, filesUnder, decisionFields: inside(card, '[data-kind="decision"] textarea').filter(usable).length,
    // The Reply of the decision he answered, live in its stay (thread-card-boxes.css).
    decisionReply: inside(card, '[data-kind="decision"] [data-testid="org-thread-box-reply"][data-stay-live]').length,
    kinds: boxes.map((b) => b.getAttribute('data-kind') ?? '').concat(card.querySelector('[data-kind="decision"]') ? ['decision'] : []),
    decision: !!card.querySelector('[data-kind="decision"]'),
  }
}
export type Places = ReturnType<typeof placesIn>

/**
 * What is wrong with the card's places, or null. Exactly one usable reply place on every card, of every kind
 * and in every state, greyed and in the stay after his choice included (2026-12-19, the user; review r1 A2:
 * a needs card in its choice stay had none, and an exemption here hid it). With threads_box_input on a boxed card
 * that takes words (`cardField`): a card that asks him nothing has its one field at its end; one that waits on his
 * decision (`asks`) has his own answer as the last of the options, in the decision's box, and none at its end
 * (2026-12-26); held by his answer (`heldByChoice`), that decision's Reply. With that switch off (today's drawing
 * kept), a card held by his own answer draws that answer where its field was for the stay (stay-said.tsx HeldField):
 * the one card let off.
 */
export function wrongOf(p: Places, cardField = false, heldByChoice = false, asks = false): string | null {
  if (p.perBox.some((n) => n > 1)) return `a box with ${Math.max(...p.perBox)} fields`
  if (p.fields > 1) return `${p.fields} fields to type in`
  if (p.own > 1) return `${p.own} places of the card's own`
  if (cardField && asks) {
    if (p.cardField > 0) return 'a field at the end of a card that waits on his decision'
    if (p.boxFields > 0) return 'a field of a box beside the decision\'s'
    if (heldByChoice) return p.fields > 0 ? 'a field he can type in on the decision he answered' : p.decisionReply === 1 ? null : 'no place to reply'
    return p.decisionReply > 0 ? 'a Reply beside the decision\'s own field' : p.own === 1 ? null : 'no answer of his own in the decision'
  }
  if (p.own === 0 && p.boxFields === 0 && (cardField || !heldByChoice)) return 'no place to reply'
  if (p.follow > 0 && p.boxFields > 0) return 'the card\'s Follow up beside a box\'s field'
  if (cardField && p.cardField !== 1) return 'not the card\'s one field at its end'
  if (cardField && (p.boxFields > 0 || p.decisionFields > 0)) return 'a field of a box or of the decision beside the card\'s'
  return null
}
