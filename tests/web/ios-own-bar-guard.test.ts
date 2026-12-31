/**
 * iOS 26 works out a navigation bar's light or dark from what scrolls under it, whatever background the page
 * gave it: a black key under the bar made the title and the clock white on white. A page that shows its bar
 * on its own background says which one it is, by `.ownBar()` or by its own `toolbarColorScheme`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../ios-native/Walnut');
const SHOWS = /\.toolbarBackground\(\.visible, for: \.navigationBar\)/g;
const SAYS = /\.toolbarColorScheme\(\w+, for: \.navigationBar\)/g;

/** How many shown bars in this source leave their light or dark to the system. */
function unsaid(source: string): number {
  const code = source.replace(/\/\/.*$/gm, '');
  return Math.max(0, (code.match(SHOWS) ?? []).length - (code.match(SAYS) ?? []).length);
}

describe('a shown navigation bar says its light or dark', () => {
  it('holds in every page of the app', () => {
    const files = readdirSync(APP, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.swift'));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => unsaid(readFileSync(path.join(APP, f), 'utf8')) > 0)).toEqual([]);
  });

  it('finds a page that leaves it out, and one that only says so in a comment', () => {
    const shows = '.toolbarBackground(.visible, for: .navigationBar)';
    expect(unsaid(shows)).toBe(1);
    expect(unsaid(`${shows}\n// .toolbarColorScheme(scheme, for: .navigationBar)`)).toBe(1);
    expect(unsaid(`${shows}\n.toolbarColorScheme(scheme, for: .navigationBar)`)).toBe(0);
    expect(unsaid('.ownBar()')).toBe(0);
  });
});
