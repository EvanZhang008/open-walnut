/**
 * The chat's split of a reply into drawn pieces (experiment threads_chat_cards, src/lib/card-chat-pieces.ts)
 * gives each card the very words the store keeps as that thread's part (readCardTags `part`), for every
 * shape a reply takes.
 */
import { describe, expect, it } from 'vitest';
import { chatCardPieces, type ChatPiece } from '../../src/lib/card-chat-pieces.js';
import { CARD_TAG_NAME, cardOpenLine, readCardTags } from '../../src/lib/card-tag.js';
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js';
import { CARD_STREAM_READ } from '../../src/lib/card-stream.js';

const A = 'th-a1b2c3d4e5f6';
const B = 'th-0f1e2d3c4b5a';
const end = (id: string, state = 'answered') => `<walnut-card thread="${id}" state="${state}" latest="Seeds are in"/>`;

/** Each card piece's words equal the store's part for that thread. */
function agrees(raw: string, pieces: ChatPiece[] | null): void {
  const read = readCardTags(raw, CARD_STREAM_READ);
  for (const p of pieces ?? []) {
    if (p.kind !== 'card' || !p.closed) continue;
    expect(p.text).toBe(read.cards.find((c) => c.thread === p.thread)?.part);
  }
}
const kinds = (pieces: ChatPiece[] | null) => pieces?.map((p) => (p.kind === 'card' ? `card:${p.thread}` : 'words'));

describe('chatCardPieces', () => {
  it('one part: the words before and after stay words, the part is the card', () => {
    const raw = ['Here is the plan.', '', cardOpenLine(A), 'Plant the tomatoes in May.', end(A), '', 'Anything else?'].join('\n');
    const pieces = chatCardPieces(raw);
    expect(kinds(pieces)).toEqual(['words', `card:${A}`, 'words']);
    expect(pieces![1]).toMatchObject({ text: 'Plant the tomatoes in May.', closed: true });
    expect(pieces![0]).toEqual({ kind: 'words', text: 'Here is the plan.' });
    agrees(raw, pieces);
  });

  it('two parts with words between them: two cards and the words in order', () => {
    const raw = [cardOpenLine(A), 'Water the beans daily.', '', '| bed | crop |', '|---|---|', '| 1 | beans |', end(A), '', 'Meanwhile:', '', cardOpenLine(B), 'The compost is still warm.', end(B, 'working')].join('\n');
    const pieces = chatCardPieces(raw);
    expect(kinds(pieces)).toEqual([`card:${A}`, 'words', `card:${B}`]);
    expect(pieces![1]).toEqual({ kind: 'words', text: 'Meanwhile:' });
    agrees(raw, pieces);
  });

  it('a closing line with no opening marker takes the words above it, as the store reads it', () => {
    const raw = ['The hedge is trimmed.', end(A)].join('\n');
    const pieces = chatCardPieces(raw);
    expect(kinds(pieces)).toEqual([`card:${A}`]);
    expect(pieces![0]).toMatchObject({ text: 'The hedge is trimmed.' });
    agrees(raw, pieces);
  });

  it('a merge-only line is no card: the reply stays as it is', () => {
    const raw = ['I folded the two questions together.', `<walnut-card thread="${B}" merge="${A}"/>`].join('\n');
    expect(chatCardPieces(raw)).toBeNull();
  });

  it('a line sharing the part above it draws no second card', () => {
    const raw = ['Both beds are dug.', end(A), end(B)].join('\n');
    const pieces = chatCardPieces(raw);
    expect(kinds(pieces)).toEqual([`card:${A}`]);
    agrees(raw, pieces);
  });

  it('a marker inside a code fence is no marker', () => {
    const raw = ['A line looks like this:', '```', cardOpenLine(A), 'words', end(A), '```'].join('\n');
    expect(chatCardPieces(raw)).toBeNull();
  });

  it('while streaming: an opening alone is the card frame already, with no words yet', () => {
    const pieces = chatCardPieces(['Before.', cardOpenLine(A)].join('\n'), true);
    expect(pieces).toEqual([{ kind: 'words', text: 'Before.' }, { kind: 'card', thread: A, text: '', closed: false }]);
  });

  it('while streaming: the words so far are the card\'s, and half a marker shows nothing of the tag', () => {
    const half = chatCardPieces([cardOpenLine(A), 'Mulch the roses.', '<walnut-card thread="th-a1b2'].join('\n'), true);
    expect(half).toEqual([{ kind: 'card', thread: A, text: 'Mulch the roses.', closed: false }]);
    const done = chatCardPieces([cardOpenLine(A), 'Mulch the roses.', end(A)].join('\n'), true);
    expect(done).toMatchObject([{ kind: 'card', thread: A, text: 'Mulch the roses.', closed: true }]);
  });

  // 2026-12-11 review: `<walnut-card thread` with no `="` yet is no span to cardSpans; the drawn words
  // (the last piece through stripTurnMarker while streaming, as the card and the chat draw it) hold it back.
  it('while streaming: a closing marker that has only begun (`<walnut-card thread`) never shows as text', () => {
    for (const lines of [
      [cardOpenLine(A), 'Mulch the roses.', `<${CARD_TAG_NAME} thread`],
      ['Prune the apple tree.', '', cardOpenLine(A), 'Mulch the roses.', `<${CARD_TAG_NAME}`],
    ]) {
      const pieces = chatCardPieces(lines.join('\n'), true);
      expect(pieces, lines.join(' / ')).not.toBeNull();
      const last = pieces!.length - 1;
      const drawn = pieces!.map((p, i) => stripTurnMarker(p.text, i === last));
      expect(drawn.join('\n')).not.toContain(`<${CARD_TAG_NAME}`);
      expect(drawn.join('\n')).toContain('Mulch the roses.');
    }
  });

  it('a half-written opening is no frame yet', () => {
    expect(chatCardPieces(['Before.', '<walnut-card open="th-a1'].join('\n'), true)).toBeNull();
  });

  it('a reply with no card tag is drawn as today', () => {
    expect(chatCardPieces('Just words.')).toBeNull();
  });
});
