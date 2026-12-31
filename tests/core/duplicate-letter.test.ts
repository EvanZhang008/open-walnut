/**
 * One send, one letter: a letter or a reply sent twice within seconds must not make the reader handle
 * the same thing twice; the same subject or the same short words later are a new letter, a new answer.
 * The pure rules of core/human-inbox/duplicate-letter.ts. Non-ASCII subjects are test data
 * (escaped): a CJK question with Latin names in it.
 */
import { describe, expect, it } from 'vitest';
import {
  findDuplicateLetter, findDuplicateReply, findOpenAsks, normalizeText, openAskHint, resendReasonOf, senderKey,
} from '../../src/core/human-inbox/duplicate-letter.js';
import { RETRY_WINDOW_MS } from '../../src/core/send-retry.js';
import type { LetterRecord, LetterSender } from '../../src/core/human-inbox/types.js';

// "Library CSV: delete 6 idle label groups?" and a rewording; "Alice cannot open Bob's seed list, grant access?".
const DELETE = 'Library CSV\uff1a\u5220\u6389 6 \u7ec4\u95f2\u7f6e\u6807\u7b7e\u5417\uff1f';
const DELETE_REWORDED = 'Library CSV\uff1a\u8981\u5220\u6389\u8fd9 6 \u7ec4\u95f2\u7f6e\u6807\u7b7e\u5417\uff1f';
const ACCESS = 'Alice \u6253\u4e0d\u5f00 Bob \u7684\u79cd\u5b50\u6e05\u5355\uff0c\u8981\u7ed9\u4ed6\u5f00\u6743\u9650\u5417\uff1f';

const LEAD: LetterSender = { sessionId: 's-lead', taskId: 't-lead', host: 'local' };
const NOW = 1_800_000_000_000;
let n = 0;
const letter = (over: Partial<LetterRecord> = {}): LetterRecord => ({
  id: `lt-test-${n++}`, subject: DELETE, type: 'action_required', bodyFormat: 'markdown', textPreview: '',
  sender: LEAD, createdAt: NOW - 30_000, read: false, pinned: false, archived: false, thread: [], ...over,
});

describe('duplicate letters: the pure rules', () => {
  it('normalizes case, spacing and trailing punctuation, full-width too', () => {
    expect(normalizeText('  Delete   the GROUPS?!  ')).toBe('delete the groups');
    expect(normalizeText(DELETE)).toBe(normalizeText('library csv:\u5220\u6389 6 \u7ec4\u95f2\u7f6e\u6807\u7b7e\u5417'));
  });

  it('a sender is its task, else its session; never an external or a plugin sender', () => {
    expect(senderKey(LEAD)).toBe('task:t-lead');
    expect(senderKey({ sessionId: 's-1', host: 'local' })).toBe('session:s-1');
    expect(senderKey({ sessionId: 'external', host: 'local' })).toBeNull();
    expect(senderKey({ sessionId: 'external', host: 'local', pluginId: 'mail', taskId: 't-x' })).toBeNull();
  });

  it('the very letter again within seconds is one send; other words, later, or another sender are another letter', () => {
    const first = letter({ createdAt: NOW - 4_000 });
    const second = letter({ createdAt: NOW - 1_000 });
    const again = (over: Partial<LetterRecord> = {}) => letter({ createdAt: NOW, ...over });
    expect(findDuplicateLetter(again(), [first, second], NOW)?.id).toBe(second.id);
    // Answered or archived, it is still the same letter seconds ago.
    expect(findDuplicateLetter(again(), [letter({ createdAt: NOW - 1_000, archived: true })], NOW)).not.toBeNull();
    expect(findDuplicateLetter(again(), [letter({ createdAt: NOW - RETRY_WINDOW_MS - 1 })], NOW)).toBeNull();
    expect(findDuplicateLetter(again({ sender: { ...LEAD, taskId: 't-main', sessionId: 's-main' } }), [first], NOW)).toBeNull();
    // Two machines that ask the same thing under one subject are two letters.
    expect(findDuplicateLetter(again({ textPreview: 'On the laptop.' }), [letter({ createdAt: NOW - 1_000, textPreview: 'On home-pc.' })], NOW)).toBeNull();
    expect(findDuplicateLetter(again({ bodyBytes: 900 }), [letter({ createdAt: NOW - 1_000, bodyBytes: 901 })], NOW)).toBeNull();
    for (const subject of [ACCESS, DELETE_REWORDED, `${DELETE}.`]) expect(findDuplicateLetter(again({ subject }), [first], NOW)).toBeNull();
    const outside = { sender: { sessionId: 'external', host: 'local' } };
    expect(findDuplicateLetter(again(outside), [letter({ createdAt: NOW - 1_000, ...outside })], NOW)).toBeNull();
  });

  it('another body of the same size is another letter, and another reply', () => {
    const first = letter({ createdAt: NOW - 1_000, bodyBytes: 40 });
    const again = letter({ createdAt: NOW, bodyBytes: 40 });
    const known = (hash?: string) => ({ own: 'h1', of: () => hash });
    expect(findDuplicateLetter(again, [first], NOW, known('h1'))?.id).toBe(first.id);
    expect(findDuplicateLetter(again, [first], NOW, known('h2'))).toBeNull();
    // One whose body nobody knows any more (a restart) is shown again, never swallowed.
    expect(findDuplicateLetter(again, [first], NOW, known())).toBeNull();
    const l = letter({ thread: [{ from: 'agent', text: 'Done.', at: NOW - 2_000, bodyFile: 'a.r0.md', bodyBytes: 40 }] });
    const reply = { text: 'Done.', bodyBytes: 40, body: 'h1' };
    expect(findDuplicateReply(l, reply, NOW, () => 'h1')).not.toBeNull();
    expect(findDuplicateReply(l, reply, NOW, () => 'h2')).toBeNull();
    expect(findDuplicateReply(l, reply, NOW)).toBeNull();
  });

  it('the sender\'s unanswered decision letters are found, whatever they ask, newest first; an answered, settled or archived one is not', () => {
    const [old, newer] = [letter({ createdAt: NOW - 3 * 60 * 60_000 }), letter({ createdAt: NOW - 60_000, subject: ACCESS })]
    expect(findOpenAsks(LEAD, [old, newer]).map((l) => l.id)).toEqual([newer.id, old.id]);
    // The note names every one: which of them the new letter repeats is the sender's to say.
    const { letterId, hint } = openAskHint([newer, old]);
    expect(letterId).toBe(newer.id);
    for (const id of [newer.id, old.id]) expect(hint).toContain(id);
    expect(openAskHint(Array.from({ length: 7 }, () => letter())).hint).toContain('and 2 more');
    expect(findOpenAsks({ ...LEAD, taskId: 't-main' }, [old])).toEqual([]);
    for (const over of [{ answered: { actionId: 'a', label: 'A', at: NOW } }, { settled: { reason: 'done', at: NOW } as never }, { archived: true }, { type: 'info' as const }]) {
      expect(findOpenAsks(LEAD, [letter(over)])).toEqual([]);
    }
  });

  it('a reply sent twice within seconds is one; the same words later, or after his own, are a new answer', () => {
    const said = { from: 'agent' as const, text: 'Done.', at: NOW - 2_000 };
    const l = letter({ thread: [said] });
    expect(findDuplicateReply(l, { text: 'Done.' }, NOW)).toEqual({ at: said.at, text: 'Done.' });
    expect(findDuplicateReply(l, { text: 'Done' }, NOW)).toBeNull();
    expect(findDuplicateReply(l, { text: 'Done.', bodyBytes: 40 }, NOW)).toBeNull();
    expect(findDuplicateReply({ thread: [said, { from: 'human', text: 'And the shed?', at: NOW - 1_000 }] }, { text: 'Done.' }, NOW)).toBeNull();
    expect(findDuplicateReply(l, { text: 'Done.' }, NOW + RETRY_WINDOW_MS)).toBeNull();
    expect(findDuplicateReply(letter(), { text: 'anything' }, NOW)).toBeNull();
  });

  it('a resend reason counts from ten characters, either spelling', () => {
    expect(resendReasonOf({ resend_reason: 'redo' })).toBe('redo');
    expect(resendReasonOf({ resend_reason: '  ' })).toBe('');
    expect(resendReasonOf({ resend_reason: '  The first one had the wrong shelf label  ' })).toBe('The first one had the wrong shelf label');
    expect(resendReasonOf({ resendReason: 'The user asked for it again' })).toBe('The user asked for it again');
  });
});
