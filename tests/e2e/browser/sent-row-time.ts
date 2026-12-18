/**
 * The time on a mocked history row, in a spec that also sends a message.
 *
 * A message just sent stays on screen as a bubble until history holds its row, and
 * the match by words only takes a dated row that is not more than 10 s older than the
 * send (BUBBLE_CLOCK_SLACK_MS in web/src/components/sessions/optimistic-dedup.ts). A
 * real row is written after the message was delivered, so it is never older. A mocked
 * row with a fixed date is: months older than a send made while the test runs, so the
 * bubble stays beside it and the spec fails (seven browser tests did on 2026-12-17).
 *
 * So each dated user row of such a spec says which one it is:
 *   - `sentRowTime()`: the row of a message sent in the test. Call it when the row is
 *     handed to history (in the route, or when it is pushed), never at file load.
 *   - `sentRowTimeFrom(iso)`: the same row in a spec that fixes the send's own time
 *     (it answers the send with its own `enqueuedAt`, or reads the time the server
 *     stored): the row's time is counted from that one.
 *   - `beforeAnySend(iso)`: a row that was there before any send, with its fixed date.
 *
 * tests/web/sent-row-time-guard.test.ts reads every browser spec for this.
 */

/** Now, or `afterMs` later: the row of a sent message, and the rows that follow it in its turn. */
export function sentRowTime(afterMs = 0): string {
  return new Date(Date.now() + afterMs).toISOString();
}

/** The row of a sent message whose send time the spec set or read itself: `iso` is not before it. */
export function sentRowTimeFrom(iso: string): string {
  return iso;
}

/** A row that was in history before the test sent anything: its fixed date, unchanged. */
export function beforeAnySend(iso: string): string {
  return iso;
}
