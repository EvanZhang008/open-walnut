/**
 * The strings the mail list and reader put on screen: a message's age, an attachment's size,
 * and the note a clipped body carries.
 *
 * Two rules under test rather than formatting taste. A stamp inside the last week reads as an
 * age ("3d ago"), because that is the window where "when" means "how long ago"; beyond it the
 * age stops being useful and the actual date is what the reader wants. And a size is never
 * printed raw: `formatSize` from the shared formatter is the one place bytes become KB/MB, so
 * an attachment chip and a truncation note cannot disagree.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  attachmentLabel,
  formatMailTime,
  senderLabel,
  truncatedNotice,
} from '../../web/src/apps/mail/mail-format';
import { dayDate } from '../../web/src/utils/time';

const NOW = Date.parse('2026-09-05T12:00:00Z');

function at(now: number) {
  vi.useFakeTimers();
  vi.setSystemTime(now);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('formatMailTime', () => {
  it('reads as an age inside the last week', () => {
    at(NOW);
    expect(formatMailTime(NOW - 20_000)).toBe('just now');
    expect(formatMailTime(NOW - 12 * 60_000)).toBe('12m ago');
    expect(formatMailTime(NOW - 5 * 3_600_000)).toBe('5h ago');
    expect(formatMailTime(NOW - 3 * 86_400_000)).toBe('3d ago');
  });

  it('reads as a date once the age stops being useful', () => {
    at(NOW);
    const old = NOW - 40 * 86_400_000;
    // The day as every screen writes it (dayDate): this year's carries no year, an older one does.
    expect(formatMailTime(old)).toBe(dayDate(old, { now: NOW }));
    expect(formatMailTime(old)).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
    expect(formatMailTime(Date.parse('2025-03-01T12:00:00Z'))).toMatch(/^[A-Z][a-z]{2} \d{1,2}, 2025$/);
  });

  it('answers with nothing for a stamp a provider never sent', () => {
    at(NOW);
    expect(formatMailTime(0)).toBe('');
    expect(formatMailTime(Number.NaN)).toBe('');
  });

  it('never reports a future stamp as an age', () => {
    at(NOW);
    // A sender's clock can be ahead; "in -3 minutes" is worse than "just now".
    expect(formatMailTime(NOW + 3 * 60_000)).toBe('just now');
  });
});

describe('attachmentLabel', () => {
  it('names the file and its size', () => {
    expect(attachmentLabel({ filename: 'agenda.pdf', bytes: 18_234 })).toBe('agenda.pdf (17.8 KB)');
  });

  it('falls back to a generic name and omits an unknown size', () => {
    expect(attachmentLabel({ bytes: 2_048 })).toBe('Attachment (2.0 KB)');
    expect(attachmentLabel({ filename: 'notes.txt' })).toBe('notes.txt');
  });
});

describe('truncatedNotice', () => {
  it('says where the body stopped', () => {
    expect(truncatedNotice(524_288)).toBe('Body truncated at 512.0 KB');
  });
});

describe('senderLabel', () => {
  it('prefers the display name and falls back to the address', () => {
    expect(senderLabel({ name: 'Alice Smith', address: 'alice@example.invalid' })).toBe('Alice Smith');
    expect(senderLabel({ address: 'alice@example.invalid' })).toBe('alice@example.invalid');
    expect(senderLabel(undefined)).toBe('Unknown sender');
  });
});

describe('hasBodyContent', () => {
  it('counts an html part only when something in it would paint', async () => {
    const { hasBodyContent } = await import('../../web/src/apps/mail/mail-reader-format');
    // A complete document whose every cell was stripped on the way here: nested empty tables, a
    // title, a style block. Nothing paints, so it is an empty body, not a blank frame.
    const shell = '<!DOCTYPE html><html><head><title>Weekly</title><style>td{color:red}</style></head>'
      + '<body style="background:#f1f4f7"><div><table><tbody><tr></tr></tbody></table></div>&nbsp;\n</body></html>';
    expect(hasBodyContent({ html: shell })).toBe(false);
    expect(hasBodyContent({ html: shell.replace('<tr></tr>', '<tr><td>Fares</td></tr>') })).toBe(true);
    expect(hasBodyContent({ html: shell.replace('<tr></tr>', '<tr><td><img src="cid:logo"></td></tr>') })).toBe(true);
    expect(hasBodyContent({ html: '   ', text: '' })).toBe(false);
    expect(hasBodyContent({ text: 'plain' })).toBe(true);
  });
});

// 2026-12-08: on an account whose organization stamps mail from outside, every row's preview was
// the same sentence. Behind the experiment `mail_preview_skips_warning`.
describe('previewText', () => {
  const WARNING = 'CAUTION: This email originated from outside of the organization. Do not click links or open attachments unless you can confirm the sender and know the content is safe.';

  it('starts at the mail\'s own words when the preview opens with an outside-sender warning', async () => {
    const { previewText } = await import('../../web/src/apps/mail/mail-format');
    expect(previewText(`${WARNING} Dear Robin, After reviewing your booking we found one thing missing.`, true))
      .toBe('Dear Robin, After reviewing your booking we found one thing missing.');
    // Other common shapes of the same warning.
    expect(previewText('[EXTERNAL] This message came from outside your organization. Hello, your berth is ready.', true))
      .toBe('Hello, your berth is ready.');
    expect(previewText('WARNING - External sender. Never open attachments you do not recognize! Do not reply with passwords. Hi all, minutes attached.', true))
      .toBe('Hi all, minutes attached.');
    expect(previewText('External email: use caution with links. Think before you click a link. The ferry leaves at 9.', true))
      .toBe('The ferry leaves at 9.');
    expect(previewText('This email is from an external sender. Be careful with links you do not recognize. Your berth is ready.', true))
      .toBe('Your berth is ready.');
  });

  it('leaves every other preview as it is', async () => {
    const { previewText } = await import('../../web/src/apps/mail/mail-format');
    const plain = 'Hi, the signed copy is attached. Do not open the old link, it expired.';
    expect(previewText(plain, true)).toBe(plain);
    // A mail ABOUT a warning is not one: its first sentence does not open as the stamp does.
    const about = 'We saw a warning about external access on your account. Do not click links in that mail.';
    expect(previewText(about, true)).toBe(about);
    // An alarm word that is not about outside mail.
    const notice = 'Notice: the dock closes at noon. Do not open gate 4 unless the harbour master says it is safe.';
    expect(previewText(notice, true)).toBe(notice);
    // An alarm word that opens a mail's own sentence: the word alone is never the warning (review, 2026-12-08).
    for (const own of [
      'External audit report attached. Please review by Friday.',
      '[EXTERNAL] Lunch tomorrow? See you at noon.',
      'External email policy update attached. Please review it.',
      'Warning: your parcel was sent from outside the harbour zone. Fees apply.',
      'I sent this email from outside the office. The meeting moved to three.',
    ]) expect(previewText(own, true), own).toBe(own);
    // Nothing but the warning: better the warning than an empty line.
    expect(previewText(WARNING, true)).toBe(WARNING);
    expect(previewText('', true)).toBe('');
    expect(previewText(undefined, true)).toBe('');
  });

  it('stops after the warning, never eating the mail\'s own sentences', async () => {
    const { previewText } = await import('../../web/src/apps/mail/mail-format');
    // The mail's own first sentence also says "do not ... link": only the stamp's sentences go, and
    // at most three after its first.
    const text = `${WARNING} Never trust a sender you do not know. Do not reply to it. Do not open links. Do not click the old link, use the new one.`;
    expect(previewText(text, true)).toBe('Do not open links. Do not click the old link, use the new one.');
  });

  it('never shows a tag a sender left in its plain text', async () => {
    const { previewText } = await import('../../web/src/apps/mail/mail-format');
    expect(previewText('Quarterly update <img title="7559" alt="7559" src="https://img.example.invalid/a.png"> Your berth report is ready', false))
      .toBe('Quarterly update Your berth report is ready');
    expect(previewText('<p>Hello <b>Robin</b>,</p> the ferry leaves at 9', false)).toBe('Hello Robin , the ferry leaves at 9');
    // A tag the snippet's end cut in half goes too.
    expect(previewText('See the chart <img alt="tide table" src="https://img.example.invalid/ti', false)).toBe('See the chart');
    // A style sheet before the first word goes, with a rule the snippet's end cut off.
    expect(previewText('#outlook a {padding:0;}body{width:100% !important; margin:0;}.ExternalClass{width:100%;} Your one-time code is ready', false))
      .toBe('Your one-time code is ready');
    expect(previewText('@media screen { .wide {display:none;} } body{margin:0} .berth-table td{padding:4px; bor', false)).toBe('');
    expect(previewText('Totals {draft: 3, sent: 2} for the week', false)).toBe('Totals {draft: 3, sent: 2} for the week');
    // A sheet cut inside a selector, before a colon, inside an at-rule: nothing of it is left.
    for (const cut of [
      "body{margin:0} .ExternalClass p, .ExternalCl",
      "body{margin:0} a[href^=\"tel",
      "body{margin:0} .berth-table td{padding",
      "body{margin:0} @media only screen and (max-wid",
      "/* reset */ body{margin:0} table td {border-collapse:collapse;} .wide > td:first-child, #main",
    ]) expect(previewText(cut, false), cut).toBe("");
    expect(previewText("<!-- body{margin:0} p.note:hover, td + td{color:#333} @import url(a.css); --> Your code is 4411", false))
      .toBe("Your code is 4411");
    // A sentence with braces is what the sender wrote, whatever it opens with.
    for (const own of [
      "a reply: please see table {a:b} for results",
      "I {heart} this plan",
      "@crew please review; thanks {draft: 2}",
      "Body {of the letter: attached} as agreed",
    ]) expect(previewText(own, false), own).toBe(own);
    // Not markup: a comparison, an address in angle brackets, a lone bracket.
    for (const own of ['Depth is < 3 m and > 1 m at low tide', 'Write to Robin <robin@ferry.example.invalid> today', '1 <2']) {
      expect(previewText(own, false), own).toBe(own);
    }
  });

  it("drops what a mail program writes where a picture or a rule was", async () => {
    const { previewText } = await import("../../web/src/apps/mail/mail-format");
    expect(previewText("[cid:logo@01DA.5F0] Hello Robin, [https://img.example.invalid/banner.png] the ferry leaves at 9", false))
      .toBe("Hello Robin, the ferry leaves at 9");
    expect(previewText("Marina news ---------------------------------- [image: Marina logo] Berth 14 is free ======", false))
      .toBe("Marina news Berth 14 is free");
    expect(previewText("View online <https://news.example.invalid/v/123> ____ Tide tables", false)).toBe("View online Tide tables");
    // A tracking address nobody can read goes; the words around it stay.
    expect(previewText("Marina logo https://t.example.invalid/L0/https:%2F%2Fmarina.example.invalid%2F/1/010101a2577eefb9-bba8c130 Your bill is ready", false))
      .toBe("Marina logo Your bill is ready");
    expect(previewText("You have an upcoming event Wednesday 12:15 ~~//~~ Invitation from the marina calendar", false))
      .toBe("You have an upcoming event Wednesday 12:15 Invitation from the marina calendar");
    expect(previewText("Marina news [----------] Berth 14 is free ( ) today", false)).toBe("Marina news Berth 14 is free today");
    // An address cut by the end of the snippet goes too.
    expect(previewText("Tide tables [https://img.example.invalid/ti", false)).toBe("Tide tables");
    // Not machine text: brackets with words, a short dash run, a bare address.
    for (const own of ["[Draft] berth list - v2", "Open 9--5 [see notes]", "See https://ferry.example.invalid/times for the times"]) {
      expect(previewText(own, false), own).toBe(own);
    }
  });

  it('is off unless the experiment is on', async () => {
    const { previewText } = await import('../../web/src/apps/mail/mail-format');
    expect(previewText(`${WARNING} Dear Robin, hello.`, false)).toBe(`${WARNING} Dear Robin, hello.`);
    expect(previewText('  spaced  ', false)).toBe('spaced');
  });
});
