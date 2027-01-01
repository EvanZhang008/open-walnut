/**
 * How the words a card keeps outside a message were told to be a message of it before they named it (src/core/org/which-message.ts): by comparing the two
 * texts at every read. Kept as those readers were (thread-unrecorded.ts, thread-status5.ts summaryUnsaid, 2026-12-31), for tests to hold the readers of
 * today against: what a card asks of him may not move by a word.
 */
import { fillsRoom } from '../../src/core/org/thread-answer-max.js'
import { isOpenerCopy } from '../../src/core/org/thread-message-fields.js'
import { holdsLines, newestWords } from '../../src/core/org/thread-one-wording.js'
import { descriptionOf, flat, splitEarlier } from '../../src/core/org/thread-reply-view.js'
import { FIRST_ROUND, hisOwnAct, isTold, oldAnswerSays, postAsk, requestsOf, validReplies } from '../../src/core/org/thread-requests.js'
import { CUT_MIN, norm, says, standsIn } from '../../src/core/org/thread-text-stands.js'
import { exchangesOf, hisOpener } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

type Slot = { text: string; at: string; interim?: boolean; clipped?: boolean }
type Any = any
const headOf = (s: Slot): string | undefined => { const head = s.clipped ? norm(s.text).replace(/\u2026$/, '').trimEnd() : ''; return head.length >= CUT_MIN ? head : undefined }
const saidBy = (slot: Slot, r: { text: string; at: string }): boolean => standsIn(slot.text, r.text) || says(slot.text, r.text) || (r.at === slot.at && (standsIn(r.text, slot.text) || holdsLines(slot.text, r.text)))

/** The first post and the answers no reply said, each with whether he had read it. */
export function oldUnrecorded(stored: OrgThread): Array<{ under: string; read: boolean }> {
  const t = newestWords(stored as Any) as Any, post = t.opener
  const slots: Array<{ under: string; slot: Slot }> = []
  if (post?.req !== undefined && !hisOpener(post) && post.text?.trim() && !post.replies?.some(isOpenerCopy) && !postAsk(post.round ?? FIRST_ROUND, validReplies(post.replies), post.from)) slots.push({ under: 'opener', slot: post })
  for (const m of t.messages) if (m.req !== undefined && m.via !== 'letter' && m.answer?.text.trim() && !m.replies?.some((r: Any) => r.text === m.answer.text)) slots.push({ under: m.id, slot: m.answer })
  const requests = requestsOf(t), said = requests.flatMap((v) => v.replies), exchanges = slots.length ? exchangesOf(t) : []
  return slots.flatMap(({ under, slot }) => {
    const head = headOf(slot)
    if (said.some((r) => saidBy(slot, r)) || (head && said.some((r) => norm(r.text).includes(head)))) return []
    const x = exchanges.find((e) => (under === 'opener' ? !!e.opener : e.messages.some((m) => m.id === under)))
    const since = (requests.find((v) => (under === 'opener' ? !v.messageIds.length : v.messageIds.includes(under)))?.replies ?? []).filter((r) => r.at >= slot.at)
    const read = !!x?.known || (under !== 'opener' && isTold(oldAnswerSays(slot as Any))) || since.some((r) => (hisOwnAct(r.acted?.how) && !r.acted!.there) || (r.acted?.how === 'done' && (r.acted.in ?? '') > slot.at))
    return [{ under, read }]
  })
}

const own = (text: string): string => flat(splitEarlier(text).head || text)
const partsOf = (text: string): string[] => (splitEarlier(text).head || text).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
/** No message said the summary. */
export function oldSummaryUnsaid(t: OrgThread): boolean {
  const its = requestsOf(t as Any).flatMap((v) => v.replies), said = its.map((r) => r.text), held = (t as Any).heldAsk
  if (t.last && its.some((r) => r.id === t.last && r.kind === 'ask' && hisOwnAct(r.acted?.how))) return false
  const text = (held ? held.reply : descriptionOf(t as Any)) ?? '', words = own(text)
  if (!words || said.some((s) => own(s) === words || standsIn(words, s))) return false
  const left = partsOf(text).filter((p) => !said.some((s) => standsIn(p, s)))
  if (left.length !== 1 || !fillsRoom(text)) return left.length > 0
  const kept = flat(left[0]!).replace(/\u2026$/, '').trimEnd()
  return kept.length < 60 || !said.flatMap(partsOf).some((p) => flat(p).startsWith(kept))
}
