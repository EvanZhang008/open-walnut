/**
 * What a Reply starts from: recipients, the `Re:` subject, and the quoted original.
 *
 * Pure, and it takes the message rather than reading the store, so
 * `tests/web/mail-compose-reply.test.ts` can grade the recipient arithmetic (which is the half
 * with a real mistake in it: reply-all that keeps your own address mails you a copy of your own
 * reply, and one that does not dedupe mails somebody twice).
 *
 * The THREADING headers are deliberately not here. `In-Reply-To` and `References` are copied by
 * the server from the cached message, so a client cannot aim a reply into a thread it never read;
 * the composer only sends the pair of ids that names the message being answered.
 */
import type { MailAddress } from '@/api/mail';
import { fullTime } from '@/utils/time';
import { addressKey } from './mail-address';

/**
 * The parts of a message a reply needs.
 *
 * `cc` and `replyTo` are optional because the cache holds rows written before `MailMessageDto`
 * carried either field, and "this message had no Cc" and "this row predates the field" are
 * different facts. Both are read here, which is what makes reply-all keep the people who were only
 * ever in Cc, and what makes an answer go to the address the sender asked for.
 */
export interface ReplyTargetMessage {
  from?: MailAddress;
  to?: MailAddress[];
  cc?: MailAddress[];
  replyTo?: MailAddress[];
  subject: string;
  sentAt: number;
  sentAtHeader?: string;
}

export interface ReplyPrefill {
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
}

/** `Re:` once, whatever the original already carried. Mirrors the server's own rule. */
export function replySubject(subject: string): string {
  const trimmed = (subject ?? '').trim();
  if (!trimmed) return 'Re:';
  return /^re:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

/** `Fwd:` once, whatever the original already carried. */
export function forwardSubject(subject: string): string {
  const trimmed = (subject ?? '').trim();
  if (!trimmed) return 'Fwd:';
  return /^fwd:/i.test(trimmed) ? trimmed : `Fwd: ${trimmed}`;
}

/**
 * The original, carried over: a header block and then its text, NOT `>` quoted.
 *
 * A forward hands somebody the message rather than answering it, so the original is content, not a
 * quotation, and the block above it is the part a reader needs to make sense of what follows.
 *
 * An html-only original contributes no text, exactly as in a reply, and for the same reason: this
 * console has no html-to-text pass, and inventing one would put a guess in somebody's outgoing
 * mail. The header block then stands alone, and the composer shows it, so nothing is hidden.
 */
export function forwardQuote(input: { message: ReplyTargetMessage; text?: string }): string {
  const head = ['--- Forwarded message ---', `From: ${senderLine(input.message)}`];
  const when = stamp(input.message);
  if (when) head.push(`Date: ${when}`);
  const subject = input.message.subject?.trim();
  if (subject) head.push(`Subject: ${subject}`);
  const body = (input.text ?? '').replace(/\r\n/g, '\n').trimEnd();
  return body ? `${head.join('\n')}\n\n${body}` : head.join('\n');
}

const mineKey = (accountAddress: string): string => accountAddress.trim().toLowerCase();

/**
 * Whether the account itself wrote this message: a Sent row, or a conversation whose newest mail is
 * the account's own answer. False while the sender is only a display name, which is no proof of anything.
 */
function sentByAccount(message: ReplyTargetMessage, accountAddress: string): boolean {
  const mine = mineKey(accountAddress);
  return !!mine && !!message.from?.address && addressKey(message.from) === mine;
}

/**
 * The people a plain Reply answers, with or without an address for each.
 *
 * `Reply-To` when the sender asked for one (that header exists precisely to redirect an answer), the
 * `From` otherwise. A message the account sent itself is answered to the people it went to, as every
 * mail client does: its sender is the one address a reply leaves out, so answering the sender would
 * open a reply with nobody in `To` whenever the newest mail of a conversation is the account's own.
 * A note to oneself, which went to nobody else, is answered to oneself.
 */
function answered(message: ReplyTargetMessage, accountAddress: string): MailAddress[] {
  if (sentByAccount(message, accountAddress)) {
    const mine = mineKey(accountAddress);
    const others = (message.to ?? []).filter((one) => !!one && (one.address ? addressKey(one) !== mine : !!one.name));
    return others.length > 0 ? others : [message.from!];
  }
  const asked = (message.replyTo ?? []).filter((one) => !!one?.address);
  return asked.length > 0 ? asked : message.from ? [message.from] : [];
}

/**
 * Who a reply goes to.
 *
 * `to` is whoever `answered` names, as far as they have an address. Reply-all adds everyone else the
 * message was addressed to, minus this account's own address, minus anybody already in `to`, deduped
 * case-insensitively because a mail server treats `Alice@x` and `alice@x` as one person.
 */
export function replyPrefill(input: {
  message: ReplyTargetMessage;
  /** The address of the account replying, in its own recipients only when it wrote to itself alone. */
  accountAddress: string;
  all: boolean;
}): ReplyPrefill {
  const { message } = input;
  const mine = mineKey(input.accountAddress);
  const taken = new Set<string>();
  const to = answered(message, input.accountAddress).filter((one) => {
    if (!one.address || taken.has(addressKey(one))) return false;
    taken.add(addressKey(one));
    return true;
  });
  const seen = new Set<string>([...(mine ? [mine] : []), ...taken]);
  const cc: MailAddress[] = [];
  if (input.all) {
    for (const one of [...(message.to ?? []), ...(message.cc ?? [])]) {
      if (!one?.address) continue;
      const key = addressKey(one);
      if (seen.has(key)) continue;
      seen.add(key);
      cc.push(one);
    }
  }
  return { to, cc, subject: replySubject(message.subject) };
}

/**
 * Whether this message is missing addresses a reply would use, so the composer must ask for them.
 *
 * A conversation-shaped provider (an Outlook mailbox) lists people by display name only, and its
 * addresses arrive with the body read. A reply opened from a list row, or from the reader before the
 * body landed, holds names with no address; asking again is how the composer gets them.
 */
export function replyAddressGap(message: ReplyTargetMessage, accountAddress: string, all: boolean): boolean {
  const people = answered(message, accountAddress);
  if (people.length === 0 || people.some((one) => !one.address)) return true;
  if (!all) return false;
  return [...(message.to ?? []), ...(message.cc ?? [])].some((one) => !!one?.name && !one.address);
}

/**
 * Who the reply does not reach yet, by name, because no address is known for them.
 *
 * What the composer shows in `To` beside the real chips, or instead of a blank field. For somebody else's
 * message that is its sender, whom a provider's own reply may still reach (`replyAddressesSender`). For the
 * account's own (`own`) it is everybody it went to who has no address, whom no provider addresses by itself:
 * left out silently, a `To` holding the others would read as complete.
 */
export function unaddressedReply(
  message: ReplyTargetMessage, accountAddress: string,
): { name: string; own?: true } | null {
  const people = answered(message, accountAddress);
  const missing = people.filter((one) => !one.address);
  if (sentByAccount(message, accountAddress)) {
    return missing.length > 0 ? { name: missing.map((one) => one.name!.trim()).join(', '), own: true } : null;
  }
  if (people.some((one) => !!one.address)) return null;
  return { name: people[0]?.name?.trim() || 'the sender' };
}

/**
 * The recipients a re-read learned that the composer does not hold yet.
 *
 * Additive only, and returned as ADDITIONS so the caller keeps the human's own chips untouched
 * (an invalid one included, in the words it was typed in). The learned sender goes to the front of
 * `To` and the learned others to the end of `Cc`, each only when nobody already holds that address
 * in any field; the account's own address is in `learned` only for a note to oneself (`replyPrefill`).
 * Nothing the human removed can come back, because before this read there was nothing with an address
 * to remove.
 */
export function learnedRecipients(input: {
  current: Array<{ address: string }>;
  learned: ReplyPrefill;
}): { to: MailAddress[]; cc: MailAddress[] } {
  const seen = new Set<string>();
  for (const one of input.current) {
    if (one.address) seen.add(addressKey(one));
  }
  const take = (list: MailAddress[]): MailAddress[] => list.filter((one) => {
    if (!one.address) return false;
    const key = addressKey(one);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { to: take(input.learned.to), cc: take(input.learned.cc) };
}

/**
 * The original, quoted, as markdown.
 *
 * It is REAL BODY TEXT: the composer shows it read-only under the textarea, and it is appended to
 * the draft body on every save, so what the recipient gets is the reply followed by what it
 * answers. An html-only original is not quoted (this console has no html-to-text pass, and
 * inventing one would put a guess in somebody's outgoing mail): the attribution line stands
 * alone, which is honest and is what a mail client shows above a collapsed quote anyway.
 */
export function quoteMarkdown(input: {
  message: ReplyTargetMessage;
  /** The plain-text half of the body, when the reader has one. */
  text?: string;
}): string {
  const who = senderLine(input.message);
  const when = stamp(input.message);
  const attribution = when ? `On ${when}, ${who} wrote:` : `${who} wrote:`;
  const body = (input.text ?? '').replace(/\r\n/g, '\n').trimEnd();
  if (!body) return attribution;
  const quoted = body.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
  return `${attribution}\n\n${quoted}`;
}

/** The body a draft is saved with: what was typed, then the quote it answers. */
export function bodyWithQuote(typed: string, quote: string | null): string {
  if (!quote) return typed;
  return `${typed.replace(/\s+$/, '')}\n\n${quote}\n`;
}

function senderLine(message: ReplyTargetMessage): string {
  const from = message.from;
  const name = from?.name?.trim() ?? '';
  const address = from?.address?.trim() ?? '';
  if (!name && !address) return 'the sender';
  // A provider that names people without an address (a display-name-only listing) must not
  // produce `Name <>`, which reads as a broken address to the person receiving the reply.
  if (!address) return name;
  return name ? `${name} <${address}>` : address;
}

/** A machine timestamp (`2026-09-09T10:21:03-07:00`), which is not a `Date` header a person wrote. */
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * The original's own `Date` header when it kept one, a local stamp otherwise.
 *
 * A header is quoted verbatim only when it is the RFC form a mail client wrote; a provider that
 * hands an ISO timestamp in that slot gets it formatted like the no-header case, because an
 * attribution line is prose and a person never writes `On 2026-09-09T10:21:03-07:00, …`.
 */
function stamp(message: ReplyTargetMessage): string {
  const header = message.sentAtHeader?.trim() ?? '';
  if (header && !ISO_STAMP.test(header)) return header;
  const at = header ? Date.parse(header) : message.sentAt;
  if (!Number.isFinite(at) || at <= 0) return '';
  return fullTime(at);
}
