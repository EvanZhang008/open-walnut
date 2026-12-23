/**
 * The shapes of a status answer's thread lines and the marks a merge leaves (status-thread-line.ts,
 * status-thread-split.ts, status-thread-title.ts), apart from their rules so user-status.ts and the
 * web console read them without the server.
 */

/** The states a status line names. */
export const THREAD_LINE_STATES = ['working', 'waiting', 'answered', 'done'] as const;
export type ThreadLineState = typeof THREAD_LINE_STATES[number];
/**
 * One status line, its ref resolved to the thread it names. `upTo`: the thread's newest message
 * (its id, '' for none) when the question listed it: a thread he wrote in since is not written from
 * an answer that never saw his new words (planThreadWrites).
 */
export interface StatusThreadLine {
  id: string; title: string; state: ThreadLineState; progress?: string; upTo?: string; hisAt?: string;
  /** threads_reply_is_card: `progress` is the session's chat reply itself, the description whole (org/reply-part.ts): never judged as a summary, never composed above a result. */
  part?: true;
  /** threads_reply_is_card: the card's one line of what is newest (org/thread-latest-write.ts). */
  latest?: string;
  /**
   * A reply's card line with no words of its own whose turn answered a message of his there with the
   * node's words, which the answers job files under that message after this write (org/thread-answers.ts):
   * the line is not nothing_to_read (readablePlan). Set only by the card turn-end door (org/reply-card.ts cardLines,
   * its `said`: a message of the turn has words beside its card lines, threads_reply_is_card off; on, a line's part
   * is its words, filed by reply-part-answers.ts, and a line with none has none).
   */
  filed?: true;
  /**
   * The Done check read this line's words as only handing the work on or holding it (org/done-has-result.ts
   * kind `handed`): its verdict wins, so the words are holding words (readablePlan), never the description
   * (2026-12-12, QA: a line read `handed` was still written, "written as given"). Set by the card turn-end
   * door (org/reply-card.ts cardLines) and by planThreadWrites from the read of the line's words.
   */
  doneHeld?: true;
  /**
   * The reply's card line said he saw the answer (seen="yes"), set by the card turn-end door (org/reply-card.ts
   * cardLines, threads_settle_seen_own on). The plan no longer reads it: a done line closes a card for his reaction
   * only on his act there (org/thread-settle.ts reactedOnItsCard).
   */
  seen?: true;
}
/** A new subject the task follows that no thread covers. */
export interface StatusThreadNew { title: string; state: 'working' | 'waiting'; progress?: string }
/** A title or a reaction for one listed thread, with its newest message then. */
export interface ThreadMark { id: string; upTo?: string; hisAt?: string; title?: string; retitle?: boolean }

/** One message the question asked about: its thread, and that thread's newest message and his newest anywhere then. */
export interface JoinMark { id: string; messageId: string; upTo?: string; hisAt?: string }
/** A FOR_USER_THREAD_SPLIT line, its ref resolved. */
export interface StatusThreadSplit extends JoinMark { title: string; state: ThreadLineState; progress?: string }

/** A merge the answer may make: its thread and the one it goes into, with each one's newest message when asked. */
export interface MergeMark { id: string; into: string; upTo?: string; intoUpTo?: string }
