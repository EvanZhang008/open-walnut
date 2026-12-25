/**
 * A stored thread as the page draws it as Requests, through the page's own functions, with the switches the user runs:
 * its group, the word at its head, and what one of its boxes says, with its key. No page.
 */
import { setThreadsRequests } from '../../src/core/org/thread-requests-switch.js'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../src/core/org/one-matter-switch.js'
import { drawDoneGroup, groupLabel, setStatusReads, setWorkingByTaskRead, threadGroupWhy } from '../../src/core/org/thread-groups.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { cardView, listedForHim, setChoiceReadsRead, setEachMessageRead, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { setAckEveryCard } from '../../web/src/components/org/ack-every-card'
import { cardBoxStatus, cardHeadStatus, conversationsOf, STATUS_LOOK } from '../../web/src/components/org/conversation-status'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { everyBoxAck } from '../../web/src/components/org/thread-card-ack'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { messageRowsOf } from '../../web/src/components/org/thread-message-rows'

const NONE = new Set<string>()

/** The switches of the store and the page, as the user has them. */
export const requestSwitches = (on: boolean): void => {
  setThreadsRequests(on); setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setReadsNothingRead(() => on); setChoiceReadsRead(() => on); setEachMessageRead(() => on)
  setHoldingAckRead(() => (on ? '2025-12-01T00:00:00.000Z' : undefined)); setAckEveryCard(() => on)
  drawDoneGroup(on); setWorkingByTaskRead(() => on); setStatusReads(() => on)
}

/** The boxes of `raw` as the page draws them, and the thread with its statuses. */
export function requestPageBoxes(raw: OrgThread) {
  const t = { ...raw, status5: status5Of(raw as never, Date.now()) } as never as Parameters<typeof conversationsOf>[0]
  const made = everyBoxAck(boxesOfCard(t as never, cardView(t as never, NONE, { reply: true }) as never, NONE, raw.state === 'needs', Date.now()))
  return { t, boxes: requestBoxes(messageRowsOf(made, { title: t.title }, false), t, conversationsOf(t)!) }
}

/** What the page draws of `raw`: its group and head, and each box that says something with its word and key. */
export function requestPage(raw: OrgThread) {
  const t = { ...raw, status5: status5Of(raw as never, Date.now()) } as never as Parameters<typeof conversationsOf>[0]
  const card = cardView(t as never, NONE, { reply: true })
  const made = everyBoxAck(boxesOfCard(t as never, card as never, NONE, raw.state === 'needs', Date.now()))
  const conv = conversationsOf(t)!
  const boxes = requestBoxes(messageRowsOf(made, { title: t.title }, false), t, conv)
  const listed = listedForHim([t as never], Date.now()).length > 0
  const boxOf = (words: string) => {
    const says = (b: (typeof boxes.open)[number]) => [b.text, ...(b.more ?? []).map((m) => m.text)].some((x) => x?.includes(words))
    const open = boxes.open.find(says), b = open ?? boxes.earlier.find(says)
    const s = b && cardBoxStatus(conv, boxes, b, { earlier: !open, below: true })
    return { open: !!open, key: b?.ack ?? null, word: s ? STATUS_LOOK[s.status].word : null }
  }
  return { listed, group: groupLabel(threadGroupWhy(t as never, listed, Date.now()).group), head: STATUS_LOOK[cardHeadStatus(conv, { closed: !!raw.closed })].word, boxOf }
}
