/**
 * The words a greyed card or box says while it stays in place (ack-stay.ts, leave-motion-stay.ts):
 * what he did on it, or where the node took it. English UI text; a group's name is read from
 * core/org/thread-groups.ts groupLabel, a thread's title is its own.
 */

/** His Acknowledge of the card or the box. */
export const ACK_WORD = 'Acknowledged';
/** A box his Follow up from its own field read (threads_box_input). */
export const FOLLOWED_WORD = 'Followed up';
/** The node moved the card to another group: "Moved to <group>". */
export const MOVED_WORD = 'Moved to';
/** The node merged the thread into another: "Merged into <title>". */
export const MERGED_WORD = 'Merged into';
/** The node closed the thread. */
export const CLOSED_WORD = 'Closed';
