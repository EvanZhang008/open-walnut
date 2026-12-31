/**
 * The short strings the mail list and reader put on screen.
 *
 * Pure, and free of anything DOM shaped, so `tests/web/mail-format.test.ts` can grade them
 * directly. Sizes go through the shared `formatSize`, never a private copy, so an attachment
 * chip and a truncation note can never print the same number two ways.
 */
import type { MailAddress, MailAttachmentMeta } from '@/api/mail';
import { formatSize } from '@/utils/format';
import { dayDate, fullTime, timeAgo } from '@/utils/time';
import { cleanAttachmentName, safeFilename } from '../../../../src/integrations/mail/attachment-name';
import { withoutMarkup } from '../../../../src/lib/mail-preview-text';

/** Past this, an age stops answering "when" and the date is what the reader wants. */
const AGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The day a stamp older than a week prints (`dayDate`: `Nov 20`, `Nov 20, 2025`), kept per local day.
 *
 * Every row of the dense grouped inbox asks for one, and building the words is the expensive part:
 * a new date formatter per call would dominate the main-thread cost of drawing a long list.
 * `dayDate`'s words depend only on the stamp's local day and today's, so the cache is keyed by both
 * and a small set of days serves every row.
 * It is dropped when the browser's language changes and whenever the page comes back into view (the
 * moment a time zone change made while the page was hidden can first be seen).
 */
const dayWords = new Map<string, string>();

const localDay = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

/** Forget every cached day (the next stamp makes its words again in the page's zone). */
export function resetMailDayCache(): void {
  dayWords.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('languagechange', resetMailDayCache);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resetMailDayCache(); });
  }
}

/**
 * A message's stamp: an age inside the last week (`3d ago`), its day beyond it (`Nov 20`).
 *
 * `sentAt` is epoch milliseconds (mail dates are instants). A provider that sent no date at all
 * gets no invented one: an empty string, so the row simply has no stamp.
 */
export function formatMailTime(sentAt: number): string {
  if (!Number.isFinite(sentAt) || sentAt <= 0) return '';
  const now = Date.now();
  if (now - sentAt < AGE_WINDOW_MS) return timeAgo(new Date(sentAt).toISOString(), { now });
  const key = `${localDay(sentAt)}|${localDay(now)}`;
  let words = dayWords.get(key);
  if (words === undefined) {
    words = dayDate(sentAt, { now });
    dayWords.set(key, words);
  }
  return words;
}

/**
 * The whole stamp (`fullTime`: `Fri, Nov 20, 2026, 9:40 PM`) for the reader's head and an ask's
 * `Date:` line, and nothing for a provider that sent no date (never the epoch's `Jan 1, 1970`).
 */
export function formatMailDate(sentAt: number): string {
  return Number.isFinite(sentAt) && sentAt > 0 ? fullTime(sentAt) : '';
}

/** An attachment chip. v1 shows metadata only: nothing here is downloadable yet. */
/**
 * An attachment's name as the console shows it: the sender's name with no control character or
 * bidirectional override (`invoice\u202Efdp.exe` would read as `invoiceexe.pdf`), by the same rule
 * the server names the file with (src/integrations/mail/attachment-name.ts).
 */
export function attachmentName(attachment: MailAttachmentMeta): string {
  return cleanAttachmentName(attachment.filename) || 'Attachment';
}

/** The name a browser saves the file under: the name the server's header and Downloads use. */
export function attachmentFileName(attachment: MailAttachmentMeta): string {
  return safeFilename(attachment.filename);
}

export function attachmentLabel(attachment: MailAttachmentMeta): string {
  const name = attachmentName(attachment);
  return attachment.bytes && attachment.bytes > 0 ? `${name} (${formatSize(attachment.bytes)})` : name;
}

export function truncatedNotice(bytes: number): string {
  return `Body truncated at ${formatSize(bytes)}`;
}

export function senderLabel(from: MailAddress | undefined): string {
  if (!from) return 'Unknown sender';
  return from.name?.trim() || from.address || 'Unknown sender';
}

/**
 * The ROW's answer to the question a sent list is scanned for: who it went to.
 *
 * The first recipient and how many more there were, never the whole list joined: a row has one line for
 * this and a message to many people would spend it all on names. `senderLabel` is the wrong answer in
 * these folders: it would print this account's own name on every row, and repeat it when the account
 * chip is also a name.
 */
export function rowRecipientLabel(to: MailAddress[] | undefined): string {
  const first = to?.[0];
  // EMPTY, not a stand-in: the row puts the word `To` in front of whatever this returns, and a message's
  // cached recipients can be empty, so a stand-in would read as "To No recipient".
  if (!first) return '';
  const name = first.name?.trim() || first.address || 'Unknown recipient';
  return to && to.length > 1 ? `${name} +${to.length - 1}` : name;
}

export function recipientLabel(to: MailAddress[]): string {
  if (to.length === 0) return '';
  return to.map((one) => one.name?.trim() || one.address).filter(Boolean).join(', ');
}

/**
 * A count as a person reads it: grouped by the browser's own locale, and never capped.
 *
 * A capped folder badge ("99+") cannot be compared with the exact count in a list header, so a
 * mismatch between them could not be told from a rounding. Exact numbers can be compared, so the
 * badge and the header print the same figure in full (1,000, not "99+").
 * Rounded and floored at zero, because it is a provider-declared number: one
 * non-integer would render as "3.0001", and a negative one is not a count of anything.
 */
export function formatCount(count: number): string {
  if (!Number.isFinite(count)) return '0';
  return Math.max(0, Math.round(count)).toLocaleString();
}

/** A word of alarm in front of the warning an organization puts on mail from outside, with its colon, dash or bracket. */
const ALARM_WORD = /^\W*(?:caution|warning|attention|notice|external|ext)\b\W*/i;
/** The warning as a label of its own: "External email", "External sender". */
const OUTSIDE_LABEL = /^\W*external\s+(?:e-?mail|mail|sender|message)\b\W*/i;
/** The sentence is about this mail... */
const OPENS_ABOUT_THE_MAIL = /^this\s+(?:e-?mail|mail|message)\b/i;
const NAMES_THE_MAIL = /\b(?:e-?mail|mail|message|sender)\b/i;
/** ...and says it came from outside. */
const CAME_FROM_OUTSIDE = /\b(?:from|originat\w+|sent|came|comes)\b[^.!?]{0,40}\b(?:outside|external(?:ly)?)\b/i;
/** A sentence that goes on warning: it tells the reader what not to do with the mail. */
const WARNING_GOES_ON = /\b(?:do not|don['\u2019]t|never|unless|be careful|use caution|exercise caution|think before)\b[^.!?]*\b(?:click|links?|attachments?|open|reply|sender|trust|recogni[sz]e|safe|credentials?|passwords?)\b/i;
const WARNING_MAX_SENTENCES = 4;

const saysMailCameFromOutside = (words: string) => CAME_FROM_OUTSIDE.test(words) && NAMES_THE_MAIL.test(words);

/**
 * Whether a preview's first sentence is that warning. An alarm word alone never makes it one
 * ("External shelf labels attached." is a mail's own sentence): what follows the word has to say
 * the mail came from outside, or the sentence is the label "External email" with nothing after it
 * but more warning.
 */
function isOutsideWarning(sentence: string): boolean {
  const afterAlarm = sentence.replace(ALARM_WORD, '');
  for (const words of [sentence, afterAlarm]) {
    const label = OUTSIDE_LABEL.exec(words);
    if (!label) continue;
    const more = words.slice(label[0].length);
    return !more || WARNING_GOES_ON.test(more) || saysMailCameFromOutside(more);
  }
  const alarmed = afterAlarm.length < sentence.length;
  return (alarmed || OPENS_ABOUT_THE_MAIL.test(afterAlarm)) && saysMailCameFromOutside(afterAlarm);
}

/**
 * The words a row shows under the subject: never a tag or a style sheet (some senders' plain text
 * part is their HTML, so a row could read `Seed list <img title="0000" alt="0000" src="https://...`
 * or `#outlook a {padding:0;}body{width:100% !important;...`). With `skipWarning`, a preview that opens with the warning
 * an organization puts on top of mail from outside ("CAUTION: This email originated from outside of
 * the organization. Do not click links...") starts at the message's own first words: otherwise every
 * outside mail on such an account would preview as the same sentence. Only the row's words change; the snippet and
 * the reader keep the warning. A preview that is nothing but the warning stays as it is.
 */
export function previewText(snippet: string | undefined | null, skipWarning: boolean): string {
  const text = withoutMarkup(snippet ?? '');
  if (!skipWarning || !text) return text;
  const sentences = text.split(/(?<=[.!?])\s+/);
  if (!isOutsideWarning(sentences[0] ?? '')) return text;
  let skip = 1;
  while (skip < Math.min(sentences.length, WARNING_MAX_SENTENCES) && WARNING_GOES_ON.test(sentences[skip]!)) skip += 1;
  const rest = sentences.slice(skip).join(' ').trim();
  return rest || text;
}

/** True when a message has not been read. IMAP states the POSITIVE, so absence is unread. */
export function isUnread(flags: string[]): boolean {
  return !flags.includes('\\Seen');
}
