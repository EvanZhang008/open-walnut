/**
 * The class of 2026-12-11 (src/lib/card-chat-pieces.ts): the chat drew a reply's cards from ONE read of
 * the whole reply, so every refusal that read gives for the reply as a whole (more than CARD_MAX lines,
 * a thread named twice, a line further up) took cards away from parts whose own line reads fine alone,
 * and a part ending in its thread's merge line was a card while written and plain words once ended.
 *
 * Two guards, each enumerated from the reader's source, so a new member fails here until it has a case:
 *  - every place readCardTags refuses (pushes to `errors`, or sets `cards`) has a reply built to trip it,
 *    and the chat still draws the cards of the parts that read alone;
 *  - every attribute an end line may carry (CARD_ATTRIBUTES) and every state (CARD_STATES) has an end
 *    line, and an opened part ending with it is the same card while written and once ended; the words
 *    above it with no opening are its card too (2026-12-12: a merge line's words drew no card).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { chatCardPieces, type ChatPiece } from '../../src/lib/card-chat-pieces.js';
import { CARD_ATTRIBUTES, CARD_MAX, CARD_STATES, CARD_TAG_NAME, CARD_TAIL_LINES, SAID_STATE, cardOpenLine, readCardTags, type CardReadOptions } from '../../src/lib/card-tag.js';
import { CARD_STREAM_READ } from '../../src/lib/card-stream.js';

const A = 'th-a1b2c3d4e5f6';
const B = 'th-0f1e2d3c4b5a';
const C = 'th-c0ffee123456';
const tag = (attrs: string) => `<${CARD_TAG_NAME} ${attrs}/>`;
const end = (id: string, state = 'answered') => tag(`thread="${id}" state="${state}"`);
const cardThreads = (pieces: ChatPiece[] | null) => (pieces ?? []).flatMap((p) => (p.kind === 'card' ? [p.thread] : []));

/** readCardTags' own refusal statements, in source order (comment lines left out). */
function readerRefusals(): string[] {
  const src = fs.readFileSync(path.resolve(__dirname, '../../src/lib/card-tag.ts'), 'utf8');
  const start = src.indexOf('export function readCardTags(');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  return body.split('\n').map((l) => l.trim())
    .filter((l) => !/^(?:\/\/|\/?\*)/.test(l))
    .filter((l) => /\berrors\.push\(|\bcards = |\bnotRead\(/.test(l) && !/const notRead = /.test(l));
}

const filler = Array.from({ length: CARD_TAIL_LINES + 1 }, (_v, n) => `Row ${n + 1} is mulched.`);
const unclosedLine = `<${CARD_TAG_NAME} thread="${B}" state="answered"`;

interface Trip { why: string; raw: string; opts: Readonly<CardReadOptions>; error: RegExp; threads: string[] }
const PER_LINE_UNCLOSED: Trip = {
  why: 'a tag that never closes', opts: CARD_STREAM_READ, error: /no closing/,
  raw: ['The hedge is trimmed.', end(A), 'The pond is clean.', unclosedLine, 'The gate is oiled.', end(C)].join('\n'), threads: [A, C],
};
// A line with a wrong part is read without it (2026-12-30): only one nothing can be taken from is refused.
const PER_LINE_UNREAD: Trip = {
  why: 'a value the reader cannot read', opts: CARD_STREAM_READ, error: /could not be read/,
  raw: ['The hedge is trimmed.', end(A), 'The pond is clean.', tag(`thread="${B}" state="answered" summary="the tag "oak" is on it"`), 'The gate is oiled.', end(C)].join('\n'), threads: [A, C],
};
const NAMED_TWICE: Trip = {
  why: 'one thread named by two lines', opts: CARD_STREAM_READ, error: /only one of them can stand/,
  raw: ['The hedge is trimmed.', end(A), 'The path is swept.', tag(`thread="${A}" state="done" needs="nothing"`), 'The gate is oiled.', end(C)].join('\n'), threads: [A, A, C],
};
const many = Array.from({ length: CARD_MAX + 1 }, (_v, n) => `th-${n}${n}aabbccddee`);
const OVER_CAP: Trip = {
  why: `more than ${CARD_MAX} lines`, opts: CARD_STREAM_READ, error: /at most/,
  raw: many.flatMap((t, n) => [cardOpenLine(t), `Bed ${n + 1} is sown.`, end(t)]).join('\n'), threads: many,
};
// Without `reply` only the last lines count; the chat reads with it, so these trip only a read without it.
const MISPLACED_UNCLOSED: Trip = {
  why: 'a tag further up that never closes', opts: {}, error: /no closing/,
  raw: ['The hedge is trimmed.', unclosedLine, ...filler, end(C)].join('\n'), threads: [C],
};
const MISPLACED: Trip = {
  why: 'a line further up', opts: {}, error: /not among the reply's last lines/,
  raw: ['The hedge is trimmed.', end(A), ...filler, end(C)].join('\n'), threads: [A, C],
};

/** Each refusal statement of the reader, in its source order, with a reply that trips it. */
const REFUSALS: Array<{ at: string; trips: Trip[] }> = [
  { at: 'errors.push(error);', trips: [PER_LINE_UNCLOSED, PER_LINE_UNREAD] }, // notRead's own push
  { at: 'notRead(lines[s.start], unclosedError(lines[s.start]), true); continue;', trips: [PER_LINE_UNCLOSED] },
  { at: 'notRead(raw, r.error, false, r.told);', trips: [PER_LINE_UNREAD] },
  { at: 'errors.push(...twice.errors);', trips: [NAMED_TWICE] }, // a thread named twice (card-merge-line.ts namedTwice)
  { at: 'let cards = read.filter(', trips: [NAMED_TWICE] },
  { at: 'errors.push(`a reply holds at most', trips: [OVER_CAP] },
  { at: 'cards = [];', trips: [OVER_CAP] },
  { at: 'notRead(lines[s.start], unclosedError(lines[s.start]), true); return;', trips: [MISPLACED_UNCLOSED] },
  { at: 'errors.push(`the card line for', trips: [MISPLACED] },
];

describe('every refusal of the whole reply\'s read leaves the chat\'s cards of the parts that read alone', () => {
  it('each refusal statement in readCardTags has its case, in source order', () => {
    const found = readerRefusals();
    expect(found.length, found.join('\n')).toBe(REFUSALS.length);
    found.forEach((line, n) => expect(line, `refusal ${n + 1}: list a case for it in REFUSALS`).toContain(REFUSALS[n]!.at));
  });

  for (const { at, trips } of REFUSALS) {
    for (const t of trips) {
      it(`${at} (${t.why}): the reply trips it, and the chat still draws ${t.threads.length} cards`, () => {
        expect(readCardTags(t.raw, t.opts).errors.some((e) => t.error.test(e))).toBe(true);
        expect(cardThreads(chatCardPieces(t.raw))).toEqual(t.threads);
      });
    }
  }
});

type Attr = (typeof CARD_ATTRIBUTES)[number];
/** An end line carrying each attribute, as a session writes it. */
const END_LINES: Record<Attr, string> = {
  thread: end(A),
  state: end(A, 'working'),
  needs: tag(`thread="${A}" state="wip" needs="you"`),
  until: tag(`thread="${A}" state="snoozed" until="4h"`),
  title: tag(`thread="${A}" state="answered" title="Herb bed"`),
  summary: tag(`thread="${A}" state="answered" summary="Basil is in."`),
  merge: tag(`thread="${A}" merge="${B}"`),
  seen: tag(`thread="${A}" state="answered" seen="yes"`),
  ask: tag(`thread="${A}" state="needs" ask="Which bed gets the mint?"`),
  options: tag(`thread="${A}" state="needs" ask="Which bed?" options="North (recommended);South"`),
  kind: tag(`thread="${A}" state="needs" ask="Which bed?" kind="choice"`),
  why: tag(`thread="${A}" state="needs" ask="Which bed?" kind="choice" why="Only you know the shade"`),
  since: tag(`thread="${A}" state="needs" ask="Which bed?" since="I measured both"`),
  decision: tag(`thread="${A}" state="needs" ask="Which bed?" decision="same"`),
  covers: tag(`thread="${A}" state="needs" ask="Which bed?" covers="yes"`),
  supersedes: tag(`thread="${A}" state="needs" ask="Which bed?" supersedes="ask-0a1b2c"`),
  words: tag(`thread="${A}" state="done" words="close the bed thread"`),
  apart: tag(`thread="${A}" state="answered" apart="the shed is another matter"`),
  under: tag(`thread="${A}" state="answered" under="${B}"`),
  latest: tag(`thread="${A}" state="answered" latest="Seeds are in"`),
  continues: tag(`thread="${A}" state="answered" continues="#3"`),
  replaces: tag(`thread="${A}" state="answered" replaces="#3"`),
  same: tag(`thread="${A}" state="answered" same="#3"`),
  follows: tag(`thread="${A}" state="answered" follows="#3"`),
  asks: tag(`thread="${A}" state="answered" asks="How deep do the seeds go?"`),
  request: tag(`thread="${A}" state="answered" request="new" title="Seed depth"`),
  about: tag(`thread="${A}" state="answered" request="new" title="Seed depth" about="How deep the seeds go in the north bed"`),
  react: tag(`thread="${A}" state="wip" react="\u{1F44D}"`),
  owed: tag(`thread="${A}" state="wip" owed="yes"`),
};
const STATE_LINES = [...CARD_STATES.filter((s) => s !== 'needs').map((s) => end(A, s)), end(A, SAID_STATE), END_LINES.ask];

/** End lines the reader refuses when read alone: each still ends an opened part's card. */
const REFUSED_ALONE: ReadonlyArray<{ why: string; line: string }> = [
  { why: 'a value the reader cannot read', line: tag(`thread="${A}" state="answered" summary="the tag "oak" is on it"`) },
  { why: 'a decision with nothing to decide', line: tag(`thread="${A}" state="needs" options="North;South"`) },
  { why: 'under and apart together', line: tag(`thread="${A}" state="answered" under="${B}" apart="the shed is another matter"`) },
];

describe('an opened part stays its thread\'s card when the reader refuses its end line', () => {
  const words = 'Prune the roses in March.';
  const before = [cardOpenLine(A), words].join('\n');
  for (const { why, line } of REFUSED_ALONE) {
    it(`${why}: the card it was while written, closed, with no line of its own`, () => {
      expect(readCardTags(line, CARD_STREAM_READ).cards, 'the reader refuses it alone').toEqual([]);
      expect(chatCardPieces(before, true)).toEqual([{ kind: 'card', thread: A, text: words, closed: false }]);
      for (const streaming of [true, false]) {
        expect(chatCardPieces(`${before}\n${line}`, streaming)).toEqual([{ kind: 'card', thread: A, text: words, closed: true }]);
        // A part opened after it still draws.
        expect(chatCardPieces([before, line, '', cardOpenLine(C), 'The gate is oiled.', end(C)].join('\n'), streaming))
          .toEqual([{ kind: 'card', thread: A, text: words, closed: true }, expect.objectContaining({ kind: 'card', thread: C, text: 'The gate is oiled.', closed: true })]);
      }
    });
  }
});

describe('a card drawn while its words are written is the same card once its end line comes', () => {
  it('but for an emoji with the answer still owed: its words are plain chat words, on no card', () => {
    const receipt = tag(`thread="${A}" state="wip" react="\u{1F44D}" owed="yes"`), words = 'I look at the roses next.';
    for (const text of [`${words}\n\n${receipt}`, `${cardOpenLine(A)}\n${words}\n${receipt}`]) expect((chatCardPieces(text, false) ?? [{ kind: 'text', text: words }]).map((p) => [p.kind === 'card', p.text])).toEqual([[false, words]]);
  });

  it('every attribute an end line may carry has an end line here, and the reader takes each alone', () => {
    expect(Object.keys(END_LINES).sort()).toEqual([...CARD_ATTRIBUTES].sort());
    for (const [attr, line] of Object.entries(END_LINES)) expect(readCardTags(line, CARD_STREAM_READ).cards, attr).toHaveLength(1);
  });

  const words = 'Prune the roses in March.';
  const before = [cardOpenLine(A), words].join('\n');
  // No opening: the words above any end line are that line's card (2026-12-12: a merge line's drew none).
  for (const line of [...Object.values(END_LINES), ...STATE_LINES]) {
    it(`words above ${line} with no opening are its card`, () => {
      const { part: _none, ...tagAlone } = readCardTags(line, CARD_STREAM_READ).cards[0]!;
      expect(chatCardPieces(`${words}\n\n${line}`, false)).toEqual([{ kind: 'card', thread: A, text: words, closed: true, tag: tagAlone }]);
      // The line alone, with no words, draws nothing.
      expect(chatCardPieces(line, false)).toBeNull();
    });
  }
  for (const line of [...Object.values(END_LINES), ...STATE_LINES]) {
    it(`ending with ${line}`, () => {
      expect(chatCardPieces(before, true)).toEqual([{ kind: 'card', thread: A, text: words, closed: false }]);
      // The end line as read alone, less the part a read of one line gives it ('').
      const { part: _none, ...tagAlone } = readCardTags(line, CARD_STREAM_READ).cards[0]!;
      for (const streaming of [true, false]) {
        expect(chatCardPieces(`${before}\n${line}`, streaming)).toEqual([{ kind: 'card', thread: A, text: words, closed: true, tag: tagAlone }]);
      }
    });
  }
});
