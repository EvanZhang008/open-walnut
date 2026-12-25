/**
 * What a BODY can teach the cache that the listing could not say: the addresses, and how to leave
 * the mailing list.
 *
 * Split out of `service.ts` because it is pure: given what is stored and what the body said, these
 * functions decide what may be written, so every interesting rule here is checkable without a
 * database or a provider. Three rules, and all three are about not trusting this path too far:
 *
 * - GAP FILL ONLY. A field that already holds an address is never touched, so a body that names a
 *   different sender than the listing did cannot rewrite history, and a provider cannot use a body
 *   read to change who a stored message came from.
 * - A SHAPE CHECK FIRST. Every address goes through the base's `ADDRESS_SHAPE`, the same one the
 *   send path applies, because the value ends up in a `from` a reply is aimed at and in the FTS
 *   index a human searches. One that fails is dropped and named, never stored.
 * - THE LISTING KEEPS THE NAME. When the listing had a display name, it stays: it is the string the
 *   human has been reading in the list, and a body is not more authoritative about it than the
 *   thread's own participant list was.
 */
import { ADDRESS_SHAPE } from './agent-format.js'
import type { MessagePayload, StoredListUnsubscribe } from './service-dto.js'
import type { MailAddress, MailBody, MailListUnsubscribe } from './types.js'

/** The address fields of one cached row: the column, and the blob the rest of them live in. */
export interface StoredAddresses {
  fromAddr: string
  payload: MessagePayload
}

export type AddressField = 'from' | 'to' | 'cc' | 'replyTo'

export interface BodyAddressFill {
  /** Set ONLY when the column was empty and the body named a usable sender. */
  fromAddr?: string
  /** The payload with the gaps filled, ready to be written back. */
  payload: MessagePayload
  /** Fields where at least one address failed the shape check, for one debug line. */
  dropped: AddressField[]
  /** Fields this fill actually wrote. Empty for every provider whose listing names addresses. */
  filled: AddressField[]
}

function usableAddress(one: MailAddress | undefined): MailAddress | undefined {
  const address = (one?.address ?? '').trim()
  if (!ADDRESS_SHAPE.test(address)) return undefined
  const name = (one?.name ?? '').trim()
  return name ? { name, address } : { address }
}

function usableList(list: MailAddress[]): MailAddress[] {
  const out: MailAddress[] = []
  for (const one of list) {
    const usable = usableAddress(one)
    if (usable) out.push(usable)
  }
  return out
}

/**
 * What a body read may add to a stored message, and nothing more.
 *
 * A conversation-shaped transport lists participants as display names with no address and only
 * reveals a real `from` on a read of the thread. Before this the stored envelope kept an empty
 * address forever: cache search could never match the sender, and Reply had nothing to prefill.
 */
export function fillAddressesFromBody(stored: StoredAddresses, body: MailBody): BodyAddressFill {
  const fill: BodyAddressFill = { payload: stored.payload, dropped: [], filled: [] }

  // Both halves have to be empty. The column is what search and the reply target read, the blob is
  // what the DTO prefers, and filling one while the other holds a name would answer two ways.
  if (body.from && !stored.fromAddr && !fill.payload.from?.address) {
    const named = usableAddress(body.from)
    if (!named) fill.dropped.push('from')
    else {
      // `||`, not `??`: a stored name of '' is a name nobody can read, so the body's wins.
      const name = fill.payload.from?.name || named.name
      fill.fromAddr = named.address
      fill.payload = {
        ...fill.payload,
        from: name ? { name, address: named.address } : { address: named.address },
      }
      fill.filled.push('from')
    }
  }

  for (const field of ['to', 'cc', 'replyTo'] as const) {
    const offered = body[field]
    // A list of display names with no address in any of them is still a gap: a conversation
    // listing names its participants that way, and treating those names as "already known" left
    // reply-all with nobody to copy (2026-10-14, an Outlook thread).
    if (!offered?.length || fill.payload[field]?.some((one) => !!one?.address?.trim())) continue
    const usable = usableList(offered)
    if (usable.length < offered.length) fill.dropped.push(field)
    if (usable.length === 0) continue
    // A person offered by name only stays on the list by name: a reply has to be able to say who it misses,
    // and a list with them left out reads as complete (2026-12-24).
    const named = field === 'replyTo' ? usable : offered.flatMap((one) => {
      const name = (one?.name ?? '').trim()
      return usableAddress(one) ?? (name ? { name, address: '' } : [])
    })
    fill.payload = { ...fill.payload, [field]: named }
    fill.filled.push(field)
  }

  return fill
}

/**
 * Did this capture come from the HEADERS, rather than only from the html on disk?
 *
 * The question the two rules below both turn on: header fields describe the message and outlive its
 * body, while a link scraped out of the stored markup describes bytes that can be unlinked.
 */
function hasHeaderSignal(held: StoredListUnsubscribe | undefined): boolean {
  return !!(held?.https?.length || held?.mailto?.length || held?.listId)
}

export interface BodyUnsubscribeFill {
  /** The payload with the gap filled, ready to be written back. */
  payload: MessagePayload
  /** What the fill wrote, so the response that FETCHED the body can carry it. Absent = nothing. */
  filled?: StoredListUnsubscribe
}

/**
 * What a body read may add about leaving this list, and nothing more.
 *
 * The same "GAP FILL, never a correction" contract as `fillAddressesFromBody`, and it exists for a
 * reason the address version does not have: `envelopeHashOf` ignores `listUnsubscribe` on purpose,
 * so no re-poll will ever rewrite the rows that predate the field. A body read is the ONLY moment an
 * old message can learn how to unsubscribe, and it must not become a second authority on mail that
 * already answered the question.
 *
 * So: a row that already holds a HEADER-derived answer is left exactly as it is, however different
 * the body's headers are (same bytes read twice can disagree — a list rotates its opaque token per
 * send, and the stored one is the one the console has been showing). A row that holds only a
 * body-scraped link keeps that link and gains the header fields around it.
 */
export function fillUnsubscribeFromBody(stored: MessagePayload, body: MailBody): BodyUnsubscribeFill {
  const offered = body.listUnsubscribe
  if (!offered || hasHeaderSignal(stored.listUnsubscribe)) return { payload: stored }
  const filled: StoredListUnsubscribe = {
    ...offered,
    ...(stored.listUnsubscribe?.bodyLink ? { bodyLink: stored.listUnsubscribe.bodyLink } : {}),
    ...(stored.listUnsubscribe?.bodyCandidates !== undefined
      ? { bodyCandidates: stored.listUnsubscribe.bodyCandidates }
      : {}),
  }
  return { payload: { ...stored, listUnsubscribe: filled }, filled }
}

/**
 * What to store about leaving this list when an envelope is rewritten, which happens on every poll
 * that changes anything at all about the row.
 *
 * The envelope's HEADERS win when it carries them: they were just re-read from the server, and a
 * list that moved its unsubscribe endpoint says so there. What survives either way is the link the
 * base found in the stored html, because an envelope knows nothing about the body on disk — and
 * without this the next flag change erased it. Same shape of problem as `senderForUpdate`.
 */
export function unsubscribeForUpdate(
  offered: MailListUnsubscribe | undefined,
  stored: MessagePayload,
): StoredListUnsubscribe | undefined {
  const held = stored.listUnsubscribe
  if (!offered) return held
  return {
    ...offered,
    ...(held?.bodyLink ? { bodyLink: held.bodyLink } : {}),
    ...(held?.bodyCandidates !== undefined ? { bodyCandidates: held.bodyCandidates } : {}),
  }
}

/**
 * The sender to store for an envelope that STILL cannot name one, when a body already could.
 *
 * Every poll that changes anything about a message (a flag, an edited subject) rewrites `from` from
 * what the LISTING says, and for a conversation transport that is a display name with no address.
 * Without this, an unrelated flag change blanked the address a body had taught the cache, and since
 * the body was already stored nothing would ever fetch it again: the fill would be lost for good.
 *
 * The envelope's NAME still wins when it has one: that field belongs to the listing and may
 * legitimately have changed. Only the hole is filled, from what is already stored for this row.
 */
export function senderForUpdate(
  from: MailAddress | undefined,
  stored: MessagePayload,
): MailAddress | undefined {
  if (from?.address) return from
  const learned = stored.from?.address
  if (!learned) return from
  const name = from?.name || stored.from?.name
  return name ? { name, address: learned } : { address: learned }
}

/**
 * The recipient list to store for an envelope, when a body read already taught real addresses.
 *
 * `senderForUpdate`'s twin for `to` and `cc`. A conversation listing names recipients as display
 * names only, and every poll that changes anything about the row (marking it read is enough)
 * rebuilt the blob from that listing. The addresses a body read filled in were then gone for good,
 * because a cached body is never fetched again, and Reply all came back with nobody to copy.
 *
 * The envelope wins whenever it names an address itself: that list was just read from the server.
 * Only a list with no address anywhere in it defers to an addressed one already stored.
 */
export function recipientsForUpdate(
  offered: MailAddress[] | undefined,
  stored: MailAddress[] | undefined,
): MailAddress[] | undefined {
  const named = (list: MailAddress[] | undefined) => !!list?.some((one) => !!one?.address?.trim())
  if (named(offered)) return offered
  return named(stored) ? stored : offered
}

/** The two columns that say WHICH message a cached row is, as the store holds them. */
export interface StoredInstant {
  sent_at: number
  received_at: number | null
}

/**
 * Whether a body cached for this row still describes the envelope that just arrived for it.
 *
 * A body is fetched once and served for good, which is right when a message id names bytes that
 * cannot change: an IMAP UID is one message forever. A conversation-shaped transport breaks that
 * assumption. Its row IS the thread, `messageId` is `<folder>:<conversation id>`, and the body it
 * hands over is "the newest message in the thread" as of the read. When a reply lands, the poll
 * returns the same id with a later delivery time, the base rewrote the envelope and kept the body,
 * and the reader showed the new sender and time over a message from weeks earlier (measured on a
 * real mailbox: a 42 KB body from August under a header dated September, `body_ref` still in the
 * August bucket).
 *
 * The signal is the timestamp pair and nothing else. A new message always moves the delivery time.
 * A flag change, a move between folders, a re-decoded subject and a sender a body later filled in
 * never do, and each of those is a reason a row gets rewritten, so comparing any field the envelope
 * may legitimately restate would retire bodies that are still right.
 */
export function bodyBelongsTo(
  stored: StoredInstant,
  write: { sentAt: number; receivedAt: number | null },
): boolean {
  return stored.sent_at === write.sentAt && (stored.received_at ?? null) === (write.receivedAt ?? null)
}

/**
 * The stored blob with everything the OLD body taught removed, for a row whose body is being
 * retired because the envelope moved.
 *
 * `bodyFormat` and `bodyTruncated` describe bytes that are about to be unlinked. `from` may carry
 * an address a body read filled in (`fillAddressesFromBody`), and that address belongs to the
 * sender of the PREVIOUS newest message: carrying it under the new listing's display name would
 * pair one person's name with another's address, and Reply would aim there. The listing's own word
 * is restored by `senderForUpdate` reading an empty `from`, and the next body read fills the gap
 * again, this time for the right message.
 *
 * `listUnsubscribe` is the one field that is only PARTLY dropped. `bodyLink` and `bodyCandidates`
 * were read out of the markup being unlinked, so they go; the header fields came from the envelope
 * (or from a body read of a message that really did carry them) and stay, because a mailing list is
 * still the same mailing list after a newer message lands in the row. A capture that was nothing but
 * a scraped link has nothing left to keep, so the whole field goes rather than a hollow object.
 */
export function payloadForRetiredBody(stored: MessagePayload): MessagePayload {
  // `to` and `cc` go with `from`, for the same reason: a body read may have filled them, and they
  // name the recipients of the previous newest message (`recipientsForUpdate` would otherwise carry
  // them under the new one). An envelope that names its own recipients restates them on this write.
  const {
    bodyFormat: _format, bodyTruncated: _truncated, from: _from, to: _to, cc: _cc, replyTo: _replyTo, listUnsubscribe, ...rest
  } = stored
  if (!hasHeaderSignal(listUnsubscribe)) return rest
  const { bodyLink: _link, bodyCandidates: _candidates, ...fromHeaders } = listUnsubscribe!
  return { ...rest, listUnsubscribe: fromHeaders }
}

/**
 * The DTO fields a fill wrote, so the read that FETCHED the body answers with them.
 *
 * Without this the console opens a thread, the sender is learned and written, and the very response
 * that learned it still says "no address": the row was read before the body arrived, and only the
 * next list would carry the fill. Empty for every provider whose listing names its addresses.
 */
export function filledAddresses(fill: BodyAddressFill): {
  from?: MailAddress
  to?: MailAddress[]
  cc?: MailAddress[]
  replyTo?: MailAddress[]
} {
  const out: { from?: MailAddress; to?: MailAddress[]; cc?: MailAddress[]; replyTo?: MailAddress[] } = {}
  for (const field of fill.filled) {
    if (field === 'from') {
      if (fill.payload.from) out.from = fill.payload.from
      continue
    }
    const list = fill.payload[field]
    if (list?.length) out[field] = list
  }
  return out
}
