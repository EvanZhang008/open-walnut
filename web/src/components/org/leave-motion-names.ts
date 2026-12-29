/**
 * The names every run of a thread card's close shares (leave-motion.ts, leave-motion-parts.ts): how a
 * list draws a thread and its answers, and the marks and events a close puts on the page.
 */
/** A thread card on every surface: the node's own, a task below's, a merged record, a folded line. */
export const CARD_ROWS = '[data-testid="org-thread"][data-thread-id]';
/**
 * Every way a list draws a thread, by its id (escaped): its card (never its Watching copy), its
 * move's line, or its title before its card draws. A card gone while its thread is drawn in one of these did not leave, it changed its
 * look (a move to another group's line): no close motion, no room kept.
 * tests/web/thread-close-motion-guard.test.ts reads this list.
 */
export const drawnAs = (q: string): string => [
  `${CARD_ROWS}[data-thread-id="${q}"]:not([data-copy])`,
  `[data-testid="org-thread-move-note"][data-moved-id="${q}"]`,
  // A card not drawn yet (cards-soon.tsx): its title, until the card draws.
  `[data-testid="org-thread-soon"][data-thread-id="${q}"]`,
].join(', ');
/**
 * One answer of a card he can acknowledge alone (thread-reply-entries.tsx), by the id its Acknowledge
 * sends (`data-ack-id`, the thread's ack_answers): when he acknowledges it and the card stays, the
 * entry leaves the card with the same close as a card (leave-motion.ts). Any row that carries its own
 * Acknowledge of one part of a thread carries these two attributes
 * (tests/web/thread-close-motion-guard.test.ts reads every such button from the source).
 */
export const ENTRY_ROWS = '[data-entry][data-ack-id]';
/** The root of a decision box (thread-decision-box.tsx DecisionBox). */
export const DECISION_ROWS = '[data-decision-box]';
/** The box around `el`: the row `scope` names, or the decision it is in when that one is nearer (2026-12-29: a decision stands inside its Request, and his pick there turned off the Acknowledge of every other message of that Request). */
export const boxAround = (el: Element | null | undefined, scope: string): HTMLElement | null => el?.closest<HTMLElement>(scope === ENTRY_ROWS ? `${scope}, ${DECISION_ROWS}` : scope) ?? el?.closest<HTMLElement>(DECISION_ROWS) ?? null;
/** One message of a Request (EachResponse.tsx): his press on it quiets its own controls, never the other messages' beside it. */
export const EACH_ROWS = '.org-request-response';
/** The entry `ack` of thread `t` (both escaped) drawn live in a card, its copies too. */
export const entryDrawnAs = (t: string, ack: string): string => `${CARD_ROWS}[data-thread-id="${t}"] [data-ack-id="${ack}"]`;
/** A copy that holds over the card that took its place (a swap): what follows it takes no click while it covers it (thread-close-motion.css). */
export const COVERS_ATTR = 'data-covers';
/**
 * A list a copy can cover a card in (COVERS_ATTR): the rule that takes the clicks of what follows
 * such a copy asks only the children of a list that carries this. Written with no such mark,
 * `[data-leaving][data-covers] ~ *`, the browser tried that rule on every element it styled,
 * anywhere on the page, and each of them looked back over all of its earlier siblings for a copy.
 * A list of thread cards carries it from the moment it is drawn (COVER_LIST_PROPS); any other list
 * gets it with its first copy that covers and keeps it: taken off, the list would be styled again
 * for nothing, and left on it costs its own children one look back each.
 */
export const COVER_LIST_ATTR = 'data-cover-list';
/**
 * What every list of thread cards spreads on its element, after its class
 * (`<ul className="org-thread-list" {...COVER_LIST_PROPS}>`: the tests that read how such a list is
 * written look for the tag and its class, tests/web/thread-layers-lists-guard.test.ts).
 * Nothing but the mark names what the rule styles, so a browser that finds the mark newly written
 * on a list has every element under the list styled again: on a list that is drawn with it, the
 * first copy that covers has nothing to write, and that work never falls into the frame of a swap.
 */
export const COVER_LIST_PROPS = { [COVER_LIST_ATTR]: '' } as const;
/** Marks a card on its way out (and keeps it out of every query for a live card). */
export const LEAVING_ATTR = 'data-leaving';
/** Tells the page a card's copy (or the surface around it) no longer holds its room: it is out of the flow, or gone. */
export const LEFT_FLOW_EVENT = 'walnut:leave-left-flow';
/** More cards than this gone in one batch is a redraw, not a close. */
export const MAX_AT_ONCE = 3;
/** A removal this soon after a click outside every card is his own change of the view. */
export const VIEW_CHANGE_MS = 400;
