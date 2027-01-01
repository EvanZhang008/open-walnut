/**
 * The chat's split of a reply into drawn pieces (experiment threads_chat_cards, src/lib/card-chat-pieces.ts)
 * gives each card the very words the store keeps as that thread's part (readCardTags `part`), for every
 * shape a reply takes.
 */
import { describe, expect, it } from 'vitest';
import { REPLY_READ, chatCardPieces, chatCards, foldCardPieces, replyMerges, type ChatPiece } from '../../src/lib/card-chat-pieces.js';
import { CARD_SHOW_READ, CARD_TAG_NAME, cardOpenLine, readCardTags } from '../../src/lib/card-tag.js';
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js';
import { CARD_STREAM_READ } from '../../src/lib/card-stream.js';

const A = 'th-a1b2c3d4e5f6';
const B = 'th-0f1e2d3c4b5a';
const end = (id: string, state = 'answered') => `<walnut-card thread="${id}" state="${state}" latest="Seeds are in"/>`;
/** A close: done with nothing for him, a line of another kind than a plain done, which he reads. */
const over = (id: string) => `<walnut-card thread="${id}" state="done" needs="nothing" latest="Seeds are in"/>`;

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

  it('words above a done line and then another card\'s line at work are the done one\'s card; above two done lines they are the chat\'s', () => {
    const raw = ['Both beds are dug.', end(A), end(B, 'working')].join('\n');
    const pieces = chatCardPieces(raw);
    expect(kinds(pieces)).toEqual([`card:${A}`]);
    agrees(raw, pieces);
    expect(chatCardPieces(['Both beds are dug.', end(A), end(B)].join('\n'))).toBeNull();
    const owed = ['Both beds are dug.', `<walnut-card thread="${A}" state="working" owed="yes"/>`, end(B)].join('\n');
    expect(kinds(chatCardPieces(owed))).toEqual([`card:${B}`]);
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

  // Two pieces; the chat draws them as ONE card of the thread (foldCardPieces, below).
  it('two parts with words for one thread: two cards, each with its own words', () => {
    const plain = ['The hedge is trimmed.', end(A), '', 'The path is swept.', over(A)].join('\n');
    expect(cards(chatCardPieces(plain)).map((p) => [p.thread, p.text, p.kind === 'card' && p.tag?.state])).toEqual([[A, 'The hedge is trimmed.', 'answered'], [A, 'The path is swept.', 'done']]);
    const twice = [cardOpenLine(A), 'Rake the leaves.', end(A), '', cardOpenLine(A), 'Compost them.', over(A)].join('\n');
    expect(cards(chatCardPieces(twice)).map((p) => [p.thread, p.text, p.kind === 'card' && p.tag?.state])).toEqual([[A, 'Rake the leaves.', 'answered'], [A, 'Compost them.', 'done']]);
    const one = (raw: string) => cards(foldCardPieces(chatCardPieces(raw)!, new Map()).pieces).map((p) => [p.thread, p.text, p.kind === 'card' && p.tag?.state]);
    expect(one(plain)).toEqual([[A, 'The hedge is trimmed.\n\nThe path is swept.', 'answered']]);
    expect(one(twice)).toEqual([[A, 'Rake the leaves.\n\nCompost them.', 'answered']]);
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

  // 2026-12-30: the server reads such a line without the part; the chat draws it as the live card and the phone's port do, refused whole.
  it('a line with an attribute the reader does not know is read without it by the server, refused whole by the chat', () => {
    const odd = `<${CARD_TAG_NAME} thread="${A}" state="answered" colour="green"/>`;
    expect(readCardTags(['Weed the onions.', odd].join('\n'), CARD_SHOW_READ).cards.map((c) => [c.thread, c.state])).toEqual([[A, 'answered']]);
    expect(chatCardPieces(['Weed the onions.', odd].join('\n'))).toBeNull();
  });

  it('an opened part that ends with its own thread\'s merge line is a card, before and after its line', () => {
    const merge = `<${CARD_TAG_NAME} thread="${A}" merge="${B}"/>`;
    const before = [cardOpenLine(A), 'Prune the roses in March.'].join('\n');
    expect(chatCardPieces(before, true)).toEqual([{ kind: 'card', thread: A, text: 'Prune the roses in March.', closed: false }]);
    expect(chatCardPieces(`${before}\n${merge}`)).toMatchObject([{ kind: 'card', thread: A, text: 'Prune the roses in March.', closed: true, tag: { thread: A, merge: B } }]);
  });
});

// 2026-12-14, QA on a real Claude Code session in a lead's chat: a reply wrote thread Y's answered line, Y's merge
// line into X, its tasks line, then one more merge line taking the message's own thread into X. The chat drew two
// cards of X: the answer, and one with no words at all (the tasks line was that merge line's "part", which the screen
// never shows) with its own Acknowledge and Reply.
describe('one card per thread a reply stands on', () => {
  const X = 'th-00000000aa02';
  const OWN = 'th-00000000aa03';
  const ANSWER = 'QA_MRG the seedlings want sun.\nWater them every other day.';
  const merge = (from: string, to: string) => `<${CARD_TAG_NAME} thread="${from}" merge="${to}"/>`;
  const hidden = { 'tasks line': '<walnut-about tasks="task-garden1"/>', 'turn marker': '<walnut-turn status="agent-ack"/>' };
  const cards = (pieces: ChatPiece[] | null) => (pieces ?? []).filter((p) => p.kind === 'card');
  // Folded by the reply's own merge lines (replyMerges), as the chat draws it.
  const drawn = (raw: string) => chatCards(raw)?.pieces ?? null;

  for (const [what, line] of Object.entries(hidden)) {
    it(`answered Y, Y merged into X, a ${what}, then the own thread merged into X: one card, Y's, with the answer`, () => {
      const raw = [ANSWER, end(A), merge(A, X), line, merge(OWN, X)].join('\n');
      const one = [{ kind: 'card', thread: A, text: ANSWER, closed: true, tag: { thread: A, state: 'answered', latest: 'Seeds are in' } }];
      expect(chatCardPieces(raw)).toEqual(one);
      expect(drawn(raw)).toEqual(one);
    });

    it(`a reply of merge lines only, with a ${what} among them, draws no card`, () => {
      expect(chatCardPieces([merge(A, X), line, merge(OWN, X)].join('\n'))).toBeNull();
      expect(chatCardPieces([line, merge(OWN, X)].join('\n'))).toBeNull();
    });
  }

  it('a merge line into X with words of its own beside the answer now on X: one card holding both words', () => {
    const raw = [ANSWER, end(A), merge(A, X), 'Moved your note there too.', merge(OWN, X)].join('\n');
    expect(cards(chatCardPieces(raw))).toHaveLength(2);
    expect(drawn(raw)).toEqual([{ kind: 'card', thread: A, text: `${ANSWER}\n\nMoved your note there too.`, closed: true, joined: [OWN], tag: { thread: A, state: 'answered', latest: 'Seeds are in' } }]);
  });

  // Review onecard r1 m3: the words between went below the card, so "Meanwhile:" read after the part it introduced.
  it('words between two parts that fold stay in reading order, inside the card; a card of another thread stays after it', () => {
    const raw = [cardOpenLine(A), 'Beds are dug.', end(A), '', 'Meanwhile:', '', cardOpenLine(OWN), 'Seeds are ordered.', merge(OWN, A)].join('\n');
    expect(drawn(raw)).toEqual([
      expect.objectContaining({ kind: 'card', thread: A, text: 'Beds are dug.\n\nMeanwhile:\n\nSeeds are ordered.', closed: true, joined: [OWN] }),
    ]);
    const across = [cardOpenLine(A), 'Beds are dug.', end(A), 'Then:', cardOpenLine(B), 'Paths are swept.', end(B), 'And:', cardOpenLine(OWN), 'Seeds are ordered.', merge(OWN, A), 'Bye.'].join('\n');
    expect(drawn(across)).toEqual([
      expect.objectContaining({ kind: 'card', thread: A, text: 'Beds are dug.\n\nThen:\n\nAnd:\n\nSeeds are ordered.' }),
      expect.objectContaining({ kind: 'card', thread: B, text: 'Paths are swept.' }),
      { kind: 'words', text: 'Bye.' },
    ]);
  });

  // Review onecard r1 M1: the fold read the threads as they are now, so a later merge of B into A redrew an old reply's
  // two cards as one, and B's open answer lost its Acknowledge. The fold takes no threads at all now: only the reply's lines.
  it('an old reply with cards of two threads stays two cards: only its own merge lines fold, a refused one folds nothing', () => {
    const old = ['Beds are dug.', end(A), '', 'See below:', '', 'Seeds are ordered.', end(B)].join('\n');
    expect(replyMerges(old).size).toBe(0);
    expect(cards(drawn(old)).map((p) => p.thread)).toEqual([A, B]);
    // B merged into A by two lines to two targets: the read refuses both (one slot, two lines), so nothing folds.
    const refused = ['Beds are dug.', end(A), 'Seeds are ordered.', merge(B, A), merge(B, X)].join('\n');
    expect(replyMerges(refused).size).toBe(0);
    expect(cards(drawn(refused)).length).toBeGreaterThan(1);
    // The same reply merging B into A once: one card.
    const once = ['Beds are dug.', end(A), 'Seeds are ordered.', merge(B, A)].join('\n');
    expect(replyMerges(once)).toEqual(new Map([[B, A]]));
    expect(cards(drawn(once))).toEqual([expect.objectContaining({ thread: A, text: 'Beds are dug.\n\nSeeds are ordered.', joined: [B] })]);
  });

  // Review onecard r1 m4: the turn's end files a merge line's words on no card when the target's kept line closes it on his words.
  it('a merge line\'s part meeting the target\'s close on his words reads as words, as the store files it on no card; a plain done line takes it', () => {
    const raw = ['Moved the note.', merge(B, A), 'All done.', `<walnut-card thread="${A}" state="done" words="that is all, thanks"/>`].join('\n');
    expect(drawn(raw)).toEqual([{ kind: 'words', text: 'Moved the note.' }, expect.objectContaining({ kind: 'card', thread: A, text: 'All done.' })]);
    // 2026-12-24: the store joins them there, as onto an answered line (reply-card-merged.ts withCarriers).
    expect(cards(drawn(['Moved the note.', merge(B, A), 'All done.', end(A, 'done')].join('\n')))).toEqual([expect.objectContaining({ thread: A, text: 'Moved the note.\n\nAll done.', joined: [B] })]);
  });

  it('a merge line\'s part meeting a decision with no words of its own stays apart from it; one with words takes it, as the store files them', () => {
    const asks = `<walnut-card thread="${A}" state="needs" ask="Open bed or frame?" options="Frame (recommended); Open bed"/>`;
    expect(drawn([cardOpenLine(B), 'Joined the note.', merge(B, A), cardOpenLine(A), asks].join('\n'))).toEqual([expect.objectContaining({ kind: 'card', thread: B, text: 'Joined the note.', tag: { thread: B, merge: A } })]);
    expect(cards(drawn([cardOpenLine(B), 'Joined the note.', merge(B, A), cardOpenLine(A), 'Once you pick, I sow.', asks].join('\n')))).toEqual([expect.objectContaining({ thread: A, text: 'Joined the note.\n\nOnce you pick, I sow.' })]);
  });

  // Review onecard r1 m5: a fold made every card a new object on every threads reload, so each card drew again.
  it('an answer in an older Request and a plain one are two cards, as the store keeps them; one below the line that opens a Request is part of it', () => {
    const line = (words: string, more = '') => `${cardOpenLine(A)}\n${words}\n<walnut-card thread="${A}" state="done"${more} latest="Seeds are in"/>`;
    const cards = (...parts: string[]) => chatCards(parts.join('\n\n'))!.pieces.filter((p) => p.kind === 'card').map((p) => (p as { text: string }).text);
    const old = line('The hose is mended.', ' request="#3"'), plain = line('The seeds are in.'), opens = line('The net is ordered.', ' request="new" title="Order a net"');
    expect(cards(plain, old)).toHaveLength(2);
    expect(cards(old, plain)).toHaveLength(2);
    expect(cards(old, old.replace('mended', 'tight'))).toHaveLength(1);
    expect(cards(opens, plain)).toHaveLength(1);
  });
  it('a piece nothing joins is given back as the same object', () => {
    const pieces = chatCardPieces(['Beds are dug.', end(A), 'Then:', 'Seeds are ordered.', end(B)].join('\n'))!;
    const { pieces: folded } = foldCardPieces(pieces, new Map());
    folded.forEach((p, i) => expect(p).toBe(pieces[i]));
  });

  // Review onecard r2 M1: a merge part written before its target's part kept the card on the merged thread with the merge
  // line's tag, so a refused merge (the store files the words on the target's own line) left the target's answer with no
  // Acknowledge in the chat, and an accepted one read its badge off the merge line.
  it('a merge part written before its target\'s part: the card stands on the target with the target\'s own line', () => {
    const raw = ['Moved the note.', merge(B, A), 'Beds are dug.', end(A)].join('\n');
    expect(cards(chatCardPieces(raw)).map((p) => p.thread)).toEqual([B, A]);
    expect(drawn(raw)).toEqual([{ kind: 'card', thread: A, text: 'Moved the note.\n\nBeds are dug.', closed: true, joined: [B], tag: { thread: A, state: 'answered', latest: 'Seeds are in' } }]);
    // Two merged threads before it: the target's card still, with both named as joined, in order.
    const two = ['Moved the note.', merge(B, A), 'And the list.', merge(OWN, A), 'Beds are dug.', end(A)].join('\n');
    expect(drawn(two)).toEqual([expect.objectContaining({ kind: 'card', thread: A, joined: [B, OWN], tag: { thread: A, state: 'answered', latest: 'Seeds are in' } })]);
    // Parts of the merged thread alone: no part of the target, so the card keeps the first part's thread and line.
    const alone = [cardOpenLine(B), 'Moved the note.', end(B), cardOpenLine(B), 'And the list.', merge(B, A)].join('\n');
    expect(drawn(alone)).toEqual([expect.objectContaining({ kind: 'card', thread: B, tag: { thread: B, state: 'answered', latest: 'Seeds are in' } })]);
  });

  // Review onecard r2 leftover (b): the chat draws a moved state line's words where the store files them. Since 2026-12-24
  // that is the target's own line (core/org/reply-card-merged.ts linesAfterMerges), unless it closes it on his words.
  it('a moved state line\'s part joins the target\'s own line, as the store files it; one that meets a close on his words reads as words', () => {
    const before = ['Paths are swept.', end(B), merge(B, A), 'Beds are dug.', end(A)].join('\n');
    expect(replyMerges(before)).toEqual(new Map([[B, A]]));
    expect(drawn(before)).toEqual([expect.objectContaining({ kind: 'card', thread: A, text: 'Paths are swept.\n\nBeds are dug.', joined: [B] })]);
    const close = ['Paths are swept.', end(B), merge(B, A), 'Beds are dug.', `<walnut-card thread="${A}" state="done" words="that is all, thanks"/>`].join('\n');
    expect(drawn(close)).toEqual([{ kind: 'words', text: 'Paths are swept.' }, expect.objectContaining({ kind: 'card', thread: A, text: 'Beds are dug.' })]);
    const after = ['Beds are dug.', end(A), 'Paths are swept.', end(B), merge(B, A)].join('\n');
    expect(drawn(after)).toEqual([expect.objectContaining({ kind: 'card', thread: A, text: 'Beds are dug.\n\nPaths are swept.', joined: [B] })]);
    // Two moved lines and no line of the target's own: the first moved is the target's kept line, the second's words join it.
    const moved = ['Paths are swept.', end(B), merge(B, A), 'Seeds are ordered.', end(OWN), merge(OWN, A)].join('\n');
    expect(drawn(moved)).toEqual([expect.objectContaining({ kind: 'card', thread: B, text: 'Paths are swept.\n\nSeeds are ordered.', joined: [OWN] })]);
    // A moved line with no line of the target: it becomes the target's line, its card stays.
    const only = ['Paths are swept.', end(B), merge(B, A)].join('\n');
    expect(drawn(only)).toEqual([expect.objectContaining({ kind: 'card', thread: B, text: 'Paths are swept.' })]);
  });

  // Review onecard r2 minor: REPLY_READ was CARD_SHOW_READ plus `reply` written out with no parity check.
  it('the whole reply\'s read is CARD_SHOW_READ with every line counting', () => {
    expect(REPLY_READ).toEqual({ ...CARD_SHOW_READ, reply: true });
  });

  it('two threads with words, apart now: two cards, as before', () => {
    const raw = ['Beds are dug.', end(A), 'Seeds are ordered.', end(B, 'working'), merge(OWN, X)].join('\n');
    expect(cards(drawn(raw)).map((p) => [p.thread, p.text])).toEqual([[A, 'Beds are dug.'], [B, 'Seeds are ordered.']]);
  });

  it('a part still being written keeps the card it joined open', () => {
    const raw = [cardOpenLine(OWN), 'Seeds go in.', merge(OWN, A), cardOpenLine(A), 'Beds are'].join('\n');
    // A's own part joined (review onecard r2 M1): the card stands on A, with no line until A's is written.
    expect(chatCards(raw, true)).toEqual({ pieces: [{ kind: 'card', thread: A, text: 'Seeds go in.\n\nBeds are', closed: false, joined: [OWN] }], tail: 0 });
  });

  // Review onecard r1 M2: the streaming mark went to the last piece, not the folded card holding the words still
  // written, so a half tag showed in the card until the next chunk.
  it('the piece still written is the folded card that holds it, so its half tag never shows', () => {
    const raw = [cardOpenLine(OWN), 'Seeds go in.', merge(OWN, A), cardOpenLine(B), 'Paths are swept.', end(B), cardOpenLine(A), 'Beds are dug.', '<walnut-th'].join('\n');
    const chat = chatCards(raw, true)!;
    expect(chat.pieces.map((p) => (p.kind === 'card' ? p.thread : 'words'))).toEqual([A, B]);
    expect(chat.tail).toBe(0);
    const tail = chat.pieces[chat.tail]!;
    expect(stripTurnMarker(tail.text, true)).toBe('Seeds go in.\n\nBeds are dug.');
  });
});

// An agent's own thread list beside the fold (foldCardPieces): main's fold draws the list inside the thread's one card.
describe('chatCards: a list-only part and the fold', () => {
  const BEDS = 'th-00000000ee01';
  const SEEDS = 'th-00000000ee03';
  const OWN = 'th-00000000ee04';
  const LIST = `th-00000000ee02: needs | wire or wood | unknown\n${SEEDS}: answered | title Seed order | seeds ordered | unknown`;
  const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`;
  const merge = (from: string, to: string) => tag(`thread="${from}" merge="${to}"`);
  const BODY = 'The tomato beds are dug.';
  const drawn = (raw: string) => chatCards(raw, false)?.pieces ?? null;
  const cards = (pieces: ChatPiece[] | null) => (pieces ?? []).filter((p) => p.kind === 'card');

  it('the list as the merge line\'s part: one card holding the list (main\'s fold)', () => {
    const raw = [BODY, '', tag(`thread="${BEDS}" state="answered" title="Tomato beds"`), LIST, merge(BEDS, SEEDS)].join('\n');
    const off = drawn(raw)!;
    expect(off).toHaveLength(1);
    expect(off[0]).toMatchObject({ kind: 'card', thread: BEDS, closed: true });
    expect(off[0]!.text).toBe(`${BODY}\n\n${LIST}`);
  });

  it('a list-only part of another thread merged into the card\'s folds in', () => {
    const raw = [cardOpenLine(BEDS), BODY, tag(`thread="${BEDS}" state="answered"`), cardOpenLine(OWN), LIST, merge(OWN, BEDS)].join('\n');
    expect(drawn(raw)).toEqual([expect.objectContaining({ kind: 'card', thread: BEDS, text: `${BODY}\n\n${LIST}`, joined: [OWN] })]);
  });

  it('a reply whose only card part is the list draws that card', () => {
    const raw = ['Plain words first.', '', cardOpenLine(OWN), LIST, merge(OWN, BEDS)].join('\n');
    expect(cards(drawn(raw))).toHaveLength(1);
  });
});
