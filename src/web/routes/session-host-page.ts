/**
 * A transcript page of a session as its own host builds it, asked by the cloud companion on the
 * host's listener link (core/session-channel/companion-host-rows.ts transcriptViaHost), for
 * session-stream-v1.ts buildTranscriptViaBridge: one build per session and page, shared and reused
 * like a bridge read, on the listener link's own permits, inside the request's deadline.
 */
import type { HostTranscriptPage, HostPageAnswer } from '../../core/session-channel/companion-host-rows.js'

/**
 * The page of `sessionId` as its host builds it, or why there is none (companion-host-rows.ts
 * HostPageAnswer; `tail` also when no linked host stands for the session).
 *
 * An older page (`before`) the host built EMPTY has two readings, and the host's own newest page
 * of the same session tells them apart:
 *   that page has rows    the host reads the session's transcript, so nothing is older than the
 *                         cursor: the empty page stands, as the leader's own answer says it
 *   it is empty too       the host builds no page of this session (the builder's answer for a
 *                         transcript it cannot read): `tail`, the older page comes from the stream
 *                         file's tail, where this session's newest page comes from
 *   it did not come       `missed`: the route's 503, and a retry asks again
 * 2026-12-12 review: the empty older page passed as "nothing older" either way, so a session
 * whose newest page came from the tail lost its Load earlier for good with 40 rows above it.
 * The second ask is the path of any newest page (same share and reuse, same permits, what the
 * request has left), made only for an empty older page, so once at the end of a history, and it
 * reuses a newest page asked a moment ago. It is part of the person's click (`settles`): a host
 * that gave a poll no answer lately is still asked. The tail is not read with the same cursor in place of
 * that ask: the two builders can stamp one message with different times inside the same second,
 * so a short session paged to its start would get its first message a second time from the tail.
 */
export async function hostBuiltTranscript(sessionId: string, page: HostTranscriptPage, answerBy: number): Promise<HostPageAnswer> {
  const answer = await hostPage(sessionId, page, answerBy)
  if (page.before === undefined || typeof answer !== 'object' || (answer.messages as unknown[]).length > 0) return answer
  const { before: _before, beforeId: _beforeId, since: _since, ...newest } = page
  const settledBy = await hostPage(sessionId, { ...newest, settles: true }, answerBy)
  return typeof settledBy === 'object' ? answer : settledBy
}

/**
 * One page asked of the session's host. A host that gave none lately for a reason of its own is
 * not asked where hostPageUnasked says so; an answer about the one session is reused for the read
 * cache's few seconds like a page. The wait is the page's one deadline at most, the wait for a
 * permit included, and never past `answerBy`: a later page is kept for the next ask.
 */
async function hostPage(sessionId: string, page: HostTranscriptPage, answerBy: number): Promise<HostPageAnswer> {
  const { hostReadable } = await import('../../core/session-channel/companion-host-ops.js')
  const readable = await hostReadable(sessionId).catch(() => null)
  if (!readable) return 'tail'
  const [{ transcriptViaHost, hostPageUnasked, hostTranscriptWaitMs }, { coalescedSessionRead, listenerPermits, HOST_PAGES_PER_HOST }, { withDeadline }] = await Promise.all([
    import('../../core/session-channel/companion-host-rows.js'), import('../ws/bridge-read-history.js'), import('../../lib/with-deadline.js'),
  ])
  const alias = readable.t.alias
  const unasked = hostPageUnasked(alias, page)
  if (unasked) return unasked
  const waitMs = Math.min(hostTranscriptWaitMs(), answerBy - Date.now())
  if (waitMs <= 0) return 'missed'
  const key = `${sessionId}|host-page|${page.rich ? 1 : 0}|${page.ids ? 1 : 0}|${page.since ?? ''}|${page.visible ?? ''}|${page.before ?? ''}|${page.beforeId ?? ''}`
  // On the listener link's own permits: a page that hangs never takes a bridge read's.
  const built = coalescedSessionRead(listenerPermits(alias), sessionId, () => transcriptViaHost(readable.t, page), key, HOST_PAGES_PER_HOST).catch((): HostPageAnswer => 'missed')
  return withDeadline(built, waitMs, (): HostPageAnswer => 'missed')
}
