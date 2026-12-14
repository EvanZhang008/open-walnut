/**
 * A reply as a person reads it, from the text a model wrote: what the leader's history parse puts
 * on a row (history-parse.ts: `splitInternalLines` for the row's text, then `markMessageAbout`),
 * for a parser that builds its rows from another file than the CLI's own transcript: the tail of a
 * stream file (transcript-from-jsonl.ts). An ACP engine's history takes the same two steps itself,
 * on rows that keep their raw text beside them (providers/acp-journal-projector.ts shownAcpMessages).
 *
 *   Walnut's own lines     taken out by the one function that knows them (lib/internal-lines.ts
 *                          splitInternalLines: thread card lines, a status report at the end, an old
 *                          version tag), and kept beside the text as `hidden`, as every parse of a
 *                          chat row keeps them (tests/lib/hidden-lines.test.ts). No second list of
 *                          them lives here.
 *   the about line         `<walnut-about tasks="..."/>` leaves the text (core/org/message-about.ts
 *                          readAboutTag), and the ids it named are the row's `about`
 *   nothing left           `text` is '': the caller gives no text row
 *
 * 2026-12-12: the tail parser gave the reply as written, so its row was longer than the same reply
 * on every other read (715 characters against 571, two card lines). A phone draws the streamed
 * reply without those lines, did not recognise the saved row as that reply, kept its temporary row,
 * and the person's next message was drawn above it, off the screen.
 * tests/core/sessions/reply-as-read-parity.test.ts holds every producer to the leader's text.
 *
 * Not derived here: the leader's fallback `about` (the turn's asker and the tasks the turn sent to,
 * when the reply named none), which needs the whole turn. Pure.
 */
import { splitInternalLines } from '../../lib/internal-lines.js'
import { readAboutTag } from '../org/message-about.js'

export interface ReplyAsRead {
  /** The words a person reads, trimmed ('' when the reply was nothing but Walnut's lines). */
  text: string
  /** The lines of Walnut's taken out of it, for a row that carries them (the leader's rich rows do; absent when none). */
  hidden?: string
  /** The tasks the reply named with its about line (absent: no line, or one naming none). */
  about?: string[]
}

/** `listHidden`: experiment threads_list_hidden as the caller read it (thread-list-switch.ts), as the leader's parse takes it. */
export function replyAsRead(written: string, listHidden = false): ReplyAsRead {
  const reply = splitInternalLines(written.trim(), listHidden)
  // Read off text the split already took the card lines from (tests/lib/card-tag-readers-guard.test.ts).
  const tag = readAboutTag(reply.text)
  return { text: tag.text.trim(), ...(reply.hidden ? { hidden: reply.hidden } : {}), ...(tag.ids.length ? { about: tag.ids } : {}) }
}
