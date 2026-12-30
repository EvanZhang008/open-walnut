/**
 * The tag model (src/core/tag-model.ts): every tag is key:value. A plain word from an older
 * client, an agent or a sync plugin keeps its meaning as a label; `created:` / `updated:` are
 * the task's own dates, worked out and never stored; a person typing a tag is told what a tag
 * is instead of having it rewritten.
 */
import { describe, expect, it } from 'vitest';
import {
  dateTags,
  effectiveTags,
  isDerivedTag,
  isNormalTag,
  localDay,
  namesDerivedTag,
  normalizeTag,
  normalizeTags,
  parseTag,
  tagInputProblem,
  tagsAreNormal,
} from '../../src/core/tag-model.js';

describe('normalizeTag', () => {
  it('keeps a key:value tag, lowercasing the key and folding spaces', () => {
    expect(normalizeTag('bed:2')).toBe('bed:2');
    expect(normalizeTag('shelf:T-100001')).toBe('shelf:T-100001');
    expect(normalizeTag('  Team : Bakery  ')).toBe('team:Bakery');
    expect(normalizeTag('note:two   words\there')).toBe('note:two words here');
    expect(normalizeTag('url:https://example.com/a')).toBe('url:https://example.com/a');
    expect(normalizeTag('a::b')).toBe('a::b');
  });

  it('turns a plain word, or text with no usable key, into a label', () => {
    expect(normalizeTag('garden')).toBe('label:garden');
    expect(normalizeTag('RYE')).toBe('label:RYE');
    expect(normalizeTag('my tag: x')).toBe('label:my tag: x');
    expect(normalizeTag('garden:')).toBe('label:garden');
    expect(normalizeTag(':garden')).toBe('label:garden');
    expect(normalizeTag('_project__Bakery')).toBe('label:_project__Bakery');
  });

  it('never stores a derived date tag: a write keeps the text as a label, a filter keeps it', () => {
    expect(normalizeTag('created:2026-10-01')).toBe('label:created:2026-10-01');
    expect(normalizeTag('Updated:2026-10-01')).toBe('label:Updated:2026-10-01');
    expect(normalizeTag('created:2026-10-01', { derived: true })).toBe('created:2026-10-01');
  });

  it('drops what has no text, and anything not a string', () => {
    expect(normalizeTag('')).toBeUndefined();
    expect(normalizeTag('   ')).toBeUndefined();
    expect(normalizeTag(':')).toBeUndefined();
    expect(normalizeTag(42)).toBeUndefined();
    expect(normalizeTag(null)).toBeUndefined();
  });

  it('keeps non-ASCII text as typed', () => {
    // A two-character CJK word (escaped), as a label and as a value.
    const cjk = '\u7d27\u6025';
    expect(normalizeTag(cjk)).toBe(`label:${cjk}`);
    expect(normalizeTag(`area:${cjk}`)).toBe(`area:${cjk}`);
  });

  it('is idempotent, the long cut included', () => {
    // The emoji (a surrogate pair, escaped) straddles the 200-character cut.
    const straddle = `k:${'z'.repeat(197)}\ud83d\ude00tail`;
    const samples = ['garden', 'Team:Bakery', 'x'.repeat(300), `k:${'y '.repeat(150)}`, 'created:2026', 'a: b  c ', '\u7d27', straddle];
    for (const raw of samples) {
      const once = normalizeTag(raw)!;
      expect(normalizeTag(once)).toBe(once);
      expect(once.length).toBeLessThanOrEqual(200);
      expect(isNormalTag(once)).toBe(true);
      expect(once).not.toMatch(/[\ud800-\udbff]$/);
    }
    expect(normalizeTag(straddle)).toBe(`k:${'z'.repeat(197)}`);
  });
});

describe('normalizeTags / tagsAreNormal / isNormalTag', () => {
  it('normalizes in order and drops duplicates the folding creates', () => {
    expect(normalizeTags(['garden', 'label:garden', 'Bed:2', 'bed:2', '', 7])).toEqual(['label:garden', 'bed:2']);
    expect(normalizeTags(undefined)).toEqual([]);
  });

  it('says whether a stored list needs a rewrite', () => {
    expect(tagsAreNormal(['label:garden', 'bed:2'])).toBe(true);
    expect(tagsAreNormal(undefined)).toBe(true);
    expect(tagsAreNormal(['garden'])).toBe(false);
    expect(tagsAreNormal(['bed:2', 'bed:2'])).toBe(false);
    expect(tagsAreNormal(['Bed:2'])).toBe(false);
    expect(tagsAreNormal(['created:2026-10-01'])).toBe(false);
    expect(isNormalTag('label:\u7d27\u6025')).toBe(true);
    expect(isNormalTag('k:a  b')).toBe(false);
    expect(isNormalTag(3)).toBe(false);
  });
});

describe('parseTag / derived tags', () => {
  it('splits a stored tag at its first colon', () => {
    expect(parseTag('shelf:T1')).toEqual({ key: 'shelf', value: 'T1' });
    expect(parseTag('a:b:c')).toEqual({ key: 'a', value: 'b:c' });
    expect(parseTag('garden')).toBeUndefined();
  });

  it('knows created:/updated: as the task\'s own dates', () => {
    expect(isDerivedTag('created:2026-10-01')).toBe(true);
    expect(isDerivedTag('updated:2026-10-01')).toBe(true);
    expect(isDerivedTag('label:created')).toBe(false);
    expect(namesDerivedTag(['bed:2', 'updated:2026-10-01'])).toBe(true);
    expect(namesDerivedTag(['bed:2'])).toBe(false);
    expect(namesDerivedTag(undefined)).toBe(false);
  });

  it('works the dates out in the given time zone, as YYYY-MM-DD', () => {
    const task = { tags: ['bed:2'], created_at: '2026-09-30T23:30:00.000Z', updated_at: '2026-10-01T08:00:00.000Z' };
    expect(dateTags(task, 'UTC')).toEqual(['created:2026-09-30', 'updated:2026-10-01']);
    // Los Angeles is UTC-7 in October: 23:30Z on 09-30 is still 09-30 there; 08:00Z is 01:00 on 10-01.
    expect(dateTags(task, 'America/Los_Angeles')).toEqual(['created:2026-09-30', 'updated:2026-10-01']);
    // Tokyo is UTC+9: 23:30Z on 09-30 is 08:30 on 10-01.
    expect(dateTags(task, 'Asia/Tokyo')[0]).toBe('created:2026-10-01');
    expect(effectiveTags(task, 'UTC')).toEqual(['bed:2', 'created:2026-09-30', 'updated:2026-10-01']);
    expect(dateTags({}, 'UTC')).toEqual([]);
    expect(localDay('not a date')).toBeUndefined();
  });
});

describe('tagInputProblem', () => {
  it('accepts a key:value tag', () => {
    expect(tagInputProblem('team:bakery')).toBeUndefined();
    expect(tagInputProblem('Bed:2')).toBeUndefined();
    expect(tagInputProblem('')).toBeUndefined();
  });

  it('tells a person why text is not a tag, and how to write it', () => {
    expect(tagInputProblem('oncall')).toMatch(/key:value.*label:oncall/);
    expect(tagInputProblem('oncall:')).toMatch(/label:oncall/);
    expect(tagInputProblem('created:2026-10-01')).toMatch(/task's own date/);
    expect(tagInputProblem('my key:x')).toMatch(/letters, digits/);
  });
});
