/**
 * The fullscreen review sidebar's pure rules (web/src/utils/review-sidebar.ts):
 * when it shows, how its cards stack beside their passages, and the short text
 * a card shows.
 */
import { describe, expect, it } from 'vitest';
import { capAbove, liftReviewCard, passageAnchors, plainExcerpt, REVIEW_MIN_BOX, reviewGutterOf, reviewSidebarOn, stackReviewCards, typingFoot, type PassagePlace } from '@/utils/review-sidebar';

const tops = (m: Map<string, number>) => Object.fromEntries(m);

describe('reviewSidebarOn', () => {
  const base = { fullscreen: true, boxWidth: REVIEW_MIN_BOX, conversationMode: true, hasQuestions: true };
  it('fullscreen, Conversation Mode, questions and a wide enough box', () => {
    expect(reviewSidebarOn(base)).toBe(true);
  });
  it('off outside fullscreen, in Tree Mode, without questions, or in a narrow box', () => {
    expect(reviewSidebarOn({ ...base, fullscreen: false })).toBe(false);
    expect(reviewSidebarOn({ ...base, conversationMode: false })).toBe(false);
    expect(reviewSidebarOn({ ...base, hasQuestions: false })).toBe(false);
    expect(reviewSidebarOn({ ...base, boxWidth: REVIEW_MIN_BOX - 1 })).toBe(false);
  });
});

describe('reviewGutterOf', () => {
  it('holds no room with no card on screen, folded or not (no blank column)', () => {
    expect(reviewGutterOf({ available: true, collapsed: false, cards: 0 })).toBeNull();
    expect(reviewGutterOf({ available: true, collapsed: true, cards: 0 })).toBeNull();
    expect(reviewGutterOf({ available: false, collapsed: false, cards: 5 })).toBeNull();
  });
  it('the card column, or the folded bar alone', () => {
    expect(reviewGutterOf({ available: true, collapsed: false, cards: 2 })).toBe('open');
    expect(reviewGutterOf({ available: true, collapsed: true, cards: 2 })).toBe('collapsed');
  });
});

describe('stackReviewCards', () => {
  it('a card sits level with its passage when nothing is in the way', () => {
    expect(tops(stackReviewCards([{ key: 'a', anchor: 40, height: 80 }, { key: 'b', anchor: 400, height: 80 }], 8))).toEqual({ a: 40, b: 400 });
  });

  it('cards close together are pushed down, in passage order, never overlapping', () => {
    const out = stackReviewCards([
      { key: 'c', anchor: 120, height: 60 },
      { key: 'a', anchor: 100, height: 100 },
      { key: 'b', anchor: 110, height: 50 },
    ], 8);
    expect(tops(out)).toEqual({ a: 100, b: 208, c: 266 });
  });

  it('the same passage keeps the input order', () => {
    const out = stackReviewCards([{ key: 'x', anchor: 10, height: 20 }, { key: 'y', anchor: 10, height: 20 }], 4);
    expect(tops(out)).toEqual({ x: 10, y: 34 });
  });

  it('a selected card sits at its passage; the ones above move up to make room', () => {
    const items = [{ key: 'a', anchor: 200, height: 100 }, { key: 'b', anchor: 250, height: 100 }, { key: 'c', anchor: 260, height: 40 }];
    expect(tops(stackReviewCards(items, 8))).toEqual({ a: 200, b: 308, c: 416 });
    expect(tops(stackReviewCards(items, 8, 'b'))).toEqual({ a: 142, b: 250, c: 358 });
  });

  it('with no room above, the cards flow down again from the top', () => {
    const items = [{ key: 'a', anchor: 0, height: 100 }, { key: 'b', anchor: 50, height: 100 }];
    expect(tops(stackReviewCards(items, 8, 'b'))).toEqual({ a: 0, b: 108 });
  });

  it('a passage above the layer (negative) still starts at 0', () => {
    expect(tops(stackReviewCards([{ key: 'a', anchor: -30, height: 20 }], 8))).toEqual({ a: 0 });
  });

  it('twenty-five cards in one long reply stack in order', () => {
    const items = Array.from({ length: 25 }, (_, i) => ({ key: `k${i}`, anchor: i * 30, height: 90 }));
    const out = stackReviewCards(items, 8);
    for (let i = 1; i < 25; i++) expect(out.get(`k${i}`)! - out.get(`k${i - 1}`)!).toBe(98);
  });
});

describe('plainExcerpt', () => {
  it('drops markdown marks and folds code', () => {
    expect(plainExcerpt('## Title\n\nSome **bold** and `code`.\n\n```ts\nconst x = 1\n```\nAfter [a link](http://x).', 200))
      .toBe('Title Some bold and code. [code] After a link.');
  });
  it('cuts at the limit with an ellipsis', () => {
    expect(plainExcerpt('one two three four five', 10)).toBe('one two…');
  });
  it('keeps non-ASCII text', () => {
    expect(plainExcerpt('你好 **世界**', 20)).toBe('你好 世界');
  });
});

describe('liftReviewCard', () => {
  const h = new Map([['a', 100], ['b', 100], ['c', 100]]);
  const t = new Map([['a', 0], ['b', 300], ['c', 500]]);
  it('moves the card up to the place asked, and the cards below stay', () => {
    expect(tops(liftReviewCard(t, h, 'c', 420, 8))).toEqual({ a: 0, b: 300, c: 420 });
  });
  it('pushes the cards above up so none overlap', () => {
    expect(tops(liftReviewCard(t, h, 'c', 250, 8))).toEqual({ a: 0, b: 142, c: 250 });
  });
  it('stops where the cards above run out of room, never above 0', () => {
    expect(tops(liftReviewCard(t, h, 'c', 0, 8))).toEqual({ a: 0, b: 108, c: 216 });
  });
  it('never moves a card down', () => {
    expect(tops(liftReviewCard(t, h, 'b', 400, 8))).toEqual(tops(t));
  });
});

describe('capAbove', () => {
  const nine = Array.from({ length: 9 }, () => ({ head: 95, bodyH: 242 }));
  it('leaves the cards above as they are where the card typed in fits under them', () => {
    expect(capAbove(nine, 16, 9 * (95 + 98 + 16), 98, 48)).toBe(98);
    expect(capAbove([], 16, 0, 98, 48)).toBe(98);
  });
  it('gives each of them less, so the card under a full column rises to its place', () => {
    const to = 9 * (95 + 98 + 16) - 101;
    const cap = capAbove(nine, 16, to, 98, 48);
    expect(cap).toBe(86);
    const key = (i: number) => `c${i}`;
    const heights = new Map([...nine.map((x, i) => [key(i), x.head + Math.min(x.bodyH, cap)] as const), ['typed', 276]]);
    const stood = new Map([...nine.map((_, i) => [key(i), i * (95 + 98 + 16)] as const), ['typed', 9 * (95 + 98 + 16)]]);
    expect(liftReviewCard(stood, heights, 'typed', to, 16).get('typed')).toBe(to);
  });
  it('never takes a card under the least a conversation shows, nor opens one shown by its head alone', () => {
    expect(capAbove(nine, 16, 100, 98, 48)).toBe(48);
    expect(capAbove(nine, 16, 100, 20, 48)).toBe(20);
  });
});

describe('passageAnchors', () => {
  const place = (at: Record<string, PassagePlace>) => (m: { key: string }) => at[m.key] ?? null;
  it('each passage at its top, the first mark of a key only, no draft, nothing above the layer', () => {
    const marks = [{ key: 'a' }, { key: 'a' }, { key: 'b', draft: true }, { key: 'c' }, { key: 'd' }];
    const tops = passageAnchors(marks, new Map(), (m) => (m === marks[1] ? 999 : place({ a: 40, b: 80, c: -2, d: 300 })(m)));
    expect(Object.fromEntries(tops)).toEqual({ a: 40, d: 300 });
  });
  it('a passage not drawn has no anchor; a later mark of its key may place it', () => {
    const marks = [{ key: 'a' }, { key: 'a' }];
    let n = 0;
    expect(Object.fromEntries(passageAnchors(marks, new Map(), () => (n++ === 0 ? null : 120)))).toEqual({ a: 120 });
  });
  it('a passage whose row the layer release has out keeps the top it had (2026-12-21: read as gone, the folded bar went)', () => {
    const before = new Map([['a', 40], ['b', 900]]);
    const tops = passageAnchors([{ key: 'a' }, { key: 'b' }, { key: 'c' }], before, place({ a: 44, b: 'out', c: 'out' }));
    // b stays where it was; c, out before it was ever read, waits for its row to come back.
    expect(Object.fromEntries(tops)).toEqual({ a: 44, b: 900 });
  });
});

describe('typingFoot', () => {
  it('keeps a line of room under a box whose field can still grow (2026-12-22: a wrapped line put the caret under the foot and the engine scrolled the timeline)', () => {
    expect(typingFoot(500, { lineHeight: 20, height: 72, maxHeight: 112 })).toBe(480);
  });
  it('a field at its tallest scrolls inside itself: the box may sit at the foot', () => {
    expect(typingFoot(500, { lineHeight: 20, height: 112, maxHeight: 112 })).toBe(500);
  });
  it('no field, or no line height read: the foot as it is', () => {
    expect(typingFoot(500, null)).toBe(500);
    expect(typingFoot(500, { lineHeight: Number.NaN, height: 32, maxHeight: 112 })).toBe(500);
  });
});
