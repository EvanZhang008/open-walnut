/**
 * The line break after a card row's own keys (web/src/components/actions/ask-card.css): which keys
 * are the row's own, and how deep under the row the rule finds them. One list for the CSS rule and
 * the checks of it (ask-card-family.ts on the page, tests/web/ask-card-break-rule.test.ts on the file).
 */

/** The containers whose keys are not the row's own: a prompt's card, the words box, the tools, the options. */
export const NOT_OWN_KEY = ['.org-answer-words', '.org-answer-options', '.kanban-prompt', '.permission-request-card', '.ask-card-tools', '.org-thread-foot-ack'] as const

/**
 * The rule finds the row's own keys up to this many levels under the row, a WebKit constraint (the
 * CSS says why); a key deeper than this would lose its break. The deepest today is three:
 * ActionNeeded's `.org-answer-inline > .org-answer-multi > .btn` (its Send).
 */
export const OWN_KEY_DEPTH = 4
