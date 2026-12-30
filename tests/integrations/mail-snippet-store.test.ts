import { describe, expect, it } from 'vitest';
import { SNIPPET_MAX_BYTES, snippetForSubject, snippetOf, snippetOverStored } from '../../src/integrations/mail/bodies.js';
import { mailRowDeliveryVersion } from '../../src/integrations/mail/router-source.js';
import type { MessageRow } from '../../src/integrations/mail/store.js';

/**
 * The snippet a mail row stores is the mail's own words: the markup a sender left in its plain text
 * is dropped when the snippet is made, not each time something reads it. The cleaner's own cases
 * are in tests/lib/mail-preview-text.test.ts; the stored row is checked in mail-sync.test.ts.
 */
describe('the snippet a mail row stores', () => {
  const sheet = '#outlook a {padding:0;} body{width:100% !important;} .ReadMsgBody{width:100%}';

  it('is one line of the words, without tags, a style sheet, picture addresses or drawn lines', () => {
    expect(snippetOf(`${sheet}\n<img src="https://img.example/logo.png" alt="logo">\nThe tide table\n moved.\n--------\n[cid:footer@01D]`))
      .toBe('The tide table moved.');
    expect(snippetOf('  Berth 12 is free\n\nfrom Monday.  ')).toBe('Berth 12 is free from Monday.');
  });

  it('finds the words behind a sheet tens of KB long, and stays inside its byte budget', () => {
    const rules = 'td.cell-a{padding:0 4px;border-collapse:collapse} '.repeat(800);
    expect(rules.length).toBeGreaterThan(32 * 1024);
    expect(snippetOf(`${rules}The paper boats race on Friday.`)).toBe('The paper boats race on Friday.');
    const long = snippetOf(`${sheet} ${'The ferry leaves at nine. '.repeat(400)}`);
    expect(long.startsWith('The ferry leaves at nine.')).toBe(true);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(SNIPPET_MAX_BYTES);
  });

  it('is empty, never a piece of the sheet, when the sheet is longer than what the snippet is made from', () => {
    expect(snippetOf(`${'td.cell-a{padding:0 4px;border-collapse:collapse} '.repeat(1600)}Your order shipped.`)).toBe('');
  });

  it('still drops a first line that only repeats the subject', () => {
    expect(snippetForSubject(`Weekly digest\n${sheet}\nReal content starts here.`, 'weekly  DIGEST')).toBe('Real content starts here.');
  });

  // A row with no body carries its snippet in the delivery version the router keys on: a snippet
  // that differs only by having been cleaned must not make an old mail a new delivery.
  describe('from an envelope, over what the row already holds', () => {
    const dirty = `${sheet} The seed list changed.`;
    /** What the version before the cleaning stored: one line, cut at the byte budget. */
    const asStoredBefore = (text: string) => Buffer.from(text.replace(/\s+/g, ' ').trim()).subarray(0, SNIPPET_MAX_BYTES).toString();
    const row = (snippet: string) => ({
      sent_at: 1, received_at: 2, body_ref: null, rfc_message_id: '<a@example.invalid>', from_addr: 'alice@example.invalid',
      subject: 'Seed list', snippet, thread_id: null, attachments_json: '[]', payload: null,
    }) as unknown as MessageRow;

    it('keeps a snippet an older version stored uncleaned while the envelope says the same text', () => {
      expect(snippetOverStored(dirty, dirty)).toBe(dirty);
      expect(snippetOverStored(`${sheet}\n  The seed list   changed.`, dirty)).toBe(dirty);
    });

    it('keeps it too when the text is longer than the snippet, so the stored one was cut', () => {
      const long = `${sheet} ${'The ferry leaves at nine. '.repeat(400)}`;
      const stored = asStoredBefore(long);
      expect(Buffer.byteLength(stored)).toBe(SNIPPET_MAX_BYTES);
      expect(snippetOverStored(long, stored)).toBe(stored);
    });

    it('so the router sees the same delivery after an envelope update of a row with no body', () => {
      const before = row(dirty);
      const after = row(snippetOverStored(dirty, before.snippet));
      expect(mailRowDeliveryVersion(after)).toBe(mailRowDeliveryVersion(before));
      // The check has teeth: the cleaned words alone would have been another delivery.
      expect(mailRowDeliveryVersion(row(snippetOf(dirty)))).not.toBe(mailRowDeliveryVersion(before));
    });

    it('takes the clean words for a new row, a row already clean, and a row whose words changed', () => {
      expect(snippetOverStored(dirty, undefined)).toBe('The seed list changed.');
      expect(snippetOverStored(dirty, '')).toBe('The seed list changed.');
      expect(snippetOverStored(dirty, 'The seed list changed.')).toBe('The seed list changed.');
      expect(snippetOverStored(`${sheet} The seed list is longer now.`, dirty)).toBe('The seed list is longer now.');
    });
  });
});
