/**
 * The words a thread card says in its own voice, one place for the web, the server's lines and every
 * test that pins them (the phone's own strings follow these). A parent line is PARENT_LABEL and the
 * parent's title, the title always a button (web/src/components/org/ThreadParentLine.tsx). A line that
 * says a message still waits asks one fact (still-waits.ts: the server's mark, toldWaits). Pure strings.
 */
/** A holding box whose node is at work, while its message still waits. */
export const STILL_WORKING = 'Still working';
/** A holding box whose card waits (state pending) or whose request was handed on, while it still waits. */
export const STILL_WAITING = 'Still waiting';
/** A box of his with no answer, while it still waits; the summary of a card the node never answered. */
export const NO_ANSWER_YET = 'No answer yet';
/** Before a card's parent title. */
export const PARENT_LABEL = 'Parent';
/** The parent title's tooltip when it has nowhere to go: no other card is under that parent here. */
export const NO_OTHER_UNDER_PARENT = 'No other thread under this parent here';
