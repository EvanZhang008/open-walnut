/** A name the server reads on a card line and the phone does not know leaves that card undrawn until it is stored. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CARD_ALIASES, CARD_ATTRIBUTES } from '../../src/lib/card-tag';

const SWIFT = readFileSync(new URL('../../ios-native/Walnut/Timeline/CardLineCheck.swift', import.meta.url), 'utf8');
const names = (what: string): string[] => {
  const list = new RegExp(`static let ${what}\\b[^=]*= \\[([\\s\\S]*?)\\]`).exec(SWIFT)?.[1] ?? '';
  return [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
};

describe('the phone reads a card line by the names the server reads', () => {
  it('knows each of them, and no other', () => {
    expect([...names('known')].sort()).toEqual([...CARD_ATTRIBUTES].sort());
  });

  it('takes the same names for another', () => {
    const pairs = names('aliases');
    expect(Object.fromEntries(pairs.flatMap((n, i) => (i % 2 ? [] : [[n, pairs[i + 1]]])))).toEqual(CARD_ALIASES);
  });
});
