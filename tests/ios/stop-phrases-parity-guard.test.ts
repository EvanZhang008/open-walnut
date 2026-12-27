import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The strings of the list that starts at `from` in `file`, escapes read. */
function phrases(file: string, from: string): string[] {
  const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
  const start = source.indexOf(from);
  expect(start, `${from} in ${file}`).toBeGreaterThan(-1);
  const list = source.slice(start + from.length, source.indexOf(']', start + from.length));
  return [...list.matchAll(/(['"])(.*?)\1/g)]
    .map((m) => m[2]!.replace(/\\u\{?([0-9a-f]{4})\}?/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))))
    .sort();
}

describe('the phrases that only ask the voice to stop', () => {
  it('are the same on the phone and on the web', () => {
    const web = phrases('web/src/voice/stop-word.ts', 'const STOP_PHRASES = new Set([');
    expect(web.length).toBeGreaterThan(20);
    expect(phrases('ios-native/Walnut/Core/StopPhrase.swift', 'static let phrases: Set<String> = [')).toEqual(web);
  });
});
