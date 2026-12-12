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

  it('a merge line with no words of its own is no card: the reply stays as it is', () => {
    const merge = `<walnut-card thread="${B}" merge="${A}"/>`;
    expect(chatCardPieces(merge)).toBeNull();
    // The words are the line's above it; the merge line after it has none.
    const raw = ['The hedge is trimmed.', end(A), merge].join('\n');
    expect(kinds(chatCardPieces(raw))).toEqual([`card:${A}`]);
  });

  it('words above a merge line with no opening are the merged thread\'s card, with or without the target\'s own line after it', () => {
    const merge = `<walnut-card thread="${B}" merge="${A}"/>`;
    const words = 'The peas go in on Friday.';
    for (const tail of [[], [end(A, 'update')], [end(A, 'working')], [end(A)]]) {
      const raw = [words, '', merge, ...tail].join('\n');
      const pieces = chatCardPieces(raw);
      expect(pieces, raw).toMatchObject([{ kind: 'card', thread: B, text: words, closed: true, tag: { thread: B, merge: A } }]);
      expect(pieces).toHaveLength(1);
    }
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

// 2026-12-11, a real reply of 6 parts and 2 more lines drew no card at all: the chat read its cards
// off the whole reply, whose store brakes (CARD_MAX lines, one line per thread) are rules for writes.
describe('chatCardPieces draws what was written, whatever the whole reply\'s read refuses', () => {
  const ids = Array.from({ length: 9 }, (_, n) => `th-${n}${n}aabbccddee`);
  const wordsOf = (n: number) => `Bed ${n + 1}: water the seedlings.\nCheck the soil in row ${n + 1}.`;
  const opened = (threads: readonly string[]) => threads.flatMap((t, n) => [cardOpenLine(t), wordsOf(n), end(t), '']);
  const cards = (pieces: ChatPiece[] | null) => (pieces ?? []).filter((p) => p.kind === 'card');

  it('six parts, a merge line and a wordless state line for ended threads: six cards with their words, nothing more', () => {
    const six = ids.slice(0, 6);
    const raw = ['Here is where each bed stands.', '', ...opened(six),
      `<${CARD_TAG_NAME} thread="${six[0]}" merge="${six[1]}"/>`,
      `<${CARD_TAG_NAME} thread="${six[2]}" state="answered" under="${six[3]}"/>`].join('\n');
    // The cause: the whole reply's read refuses every card of it.
    expect(readCardTags(raw, CARD_STREAM_READ).cards).toEqual([]);
    const pieces = chatCardPieces(raw);
    expect(kinds(pieces)).toEqual(['words', ...six.map((t) => `card:${t}`)]);
    cards(pieces).forEach((p, n) => {
      expect(p).toMatchObject({ thread: six[n], text: wordsOf(n), closed: true, tag: { thread: six[n], state: 'answered' } });
    });
  });

  it('two parts with words for one thread: two cards, each with its own words', () => {
    const plain = ['The hedge is trimmed.', end(A), '', 'The path is swept.', end(A, 'done')].join('\n');
    expect(cards(chatCardPieces(plain)).map((p) => [p.thread, p.text, p.kind === 'card' && p.tag?.state])).toEqual([[A, 'The hedge is trimmed.', 'answered'], [A, 'The path is swept.', 'done']]);
    const twice = [cardOpenLine(A), 'Rake the leaves.', end(A), '', cardOpenLine(A), 'Compost them.', end(A, 'done')].join('\n');
    expect(cards(chatCardPieces(twice)).map((p) => [p.thread, p.text, p.kind === 'card' && p.tag?.state])).toEqual([[A, 'Rake the leaves.', 'answered'], [A, 'Compost them.', 'done']]);
  });

  it('nine parts: nine cards, opened or not', () => {
    expect(cards(chatCardPieces(opened(ids).join('\n'))).map((p) => p.text)).toEqual(ids.map((_t, n) => wordsOf(n)));
    const plain = ids.flatMap((t, n) => [wordsOf(n), end(t)]).join('\n');
    expect(cards(chatCardPieces(plain)).map((p) => p.kind === 'card' && p.thread)).toEqual(ids);
  });

  it('a line with an attribute the reader does not know: an opened part stays its card with no line, an unopened one stays words', () => {
    const odd = `<${CARD_TAG_NAME} thread="${A}" state="answered" colour="green"/>`;
    const peas = expect.objectContaining({ kind: 'card', thread: B, text: 'Stake the peas.', closed: true });
    // Opened: the card it was while written, before and after the refused line; it carries no tag.
    const before = [cardOpenLine(A), 'Weed the onions.'].join('\n');
    expect(chatCardPieces(before, true)).toEqual([{ kind: 'card', thread: A, text: 'Weed the onions.', closed: false }]);
    expect(chatCardPieces(`${before}\n${odd}`, true)).toEqual([{ kind: 'card', thread: A, text: 'Weed the onions.', closed: true }]);
    expect(chatCardPieces([before, odd, '', cardOpenLine(B), 'Stake the peas.', end(B)].join('\n')))
      .toEqual([{ kind: 'card', thread: A, text: 'Weed the onions.', closed: true }, peas]);
    // No opening: the words were plain while written and stay plain.
    const plain = ['Weed the onions.', odd, '', 'Stake the peas.', end(B)].join('\n');
    expect(chatCardPieces('Weed the onions.', true)).toBeNull();
    expect(chatCardPieces(plain)).toEqual([{ kind: 'words', text: 'Weed the onions.' }, peas]);
  });

  it('an opened part that ends with its own thread\'s merge line is a card, before and after its line', () => {
    const merge = `<${CARD_TAG_NAME} thread="${A}" merge="${B}"/>`;
    const before = [cardOpenLine(A), 'Prune the roses in March.'].join('\n');
    expect(chatCardPieces(before, true)).toEqual([{ kind: 'card', thread: A, text: 'Prune the roses in March.', closed: false }]);
    expect(chatCardPieces(`${before}\n${merge}`)).toMatchObject([{ kind: 'card', thread: A, text: 'Prune the roses in March.', closed: true, tag: { thread: A, merge: B } }]);
  });
});
