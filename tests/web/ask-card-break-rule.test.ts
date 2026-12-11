/**
 * The card row's line break after its own keys (web/src/components/actions/ask-card.css) is written
 * out level by level, WebKit's constraint (tests/web/css-has-invalidation-ratchet.test.ts, shape 3):
 * the list of containers whose keys are not the row's own appears in it ten times. Every copy is the
 * one list the page checks use (tests/e2e/browser/ask-card-break.ts), and the rule reaches the depth
 * those checks hold every card to, so a container added in one place and missed in another fails here.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { NOT_OWN_KEY, OWN_KEY_DEPTH } from '../e2e/browser/ask-card-break';

const CSS = path.join(__dirname, '../../web/src/components/actions/ask-card.css');

/** The argument of the parenthesis at `open`, its nested parentheses balanced. */
function argAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error('unbalanced');
}

/** Split at top-level commas. */
function splitTop(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of text) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

describe('the ask card row break', () => {
  const css = fs.readFileSync(CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const start = css.indexOf('.ask-card-answer:has(');
  const own = argAt(css, start + '.ask-card-answer:has'.length);
  const branches = splitTop(own);

  it('is the rule after the row\'s own keys, followed by its words box', () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(css.slice(start + '.ask-card-answer:has'.length + own.length + 2).trimStart().startsWith(':has(.org-answer-words)::before')).toBe(true);
  });

  it('finds the row\'s own keys at every level up to OWN_KEY_DEPTH, and no deeper', () => {
    expect(branches).toHaveLength(OWN_KEY_DEPTH);
    branches.forEach((b, i) => {
      expect(b.startsWith('>'), b).toBe(true);
      expect(b.split('>').filter((s) => s.trim()).length, `branch ${i + 1}: ${b}`).toBe(i + 1);
      expect(b.trim().endsWith(`:is(.btn, .approval-actions):not(${NOT_OWN_KEY.join(', ')})`), b).toBe(true);
    });
  });

  it('every copy of the containers list is the one list', () => {
    const lists: string[] = [];
    for (let i = own.indexOf(':not('); i >= 0; i = own.indexOf(':not(', i + 1)) lists.push(splitTop(argAt(own, i + ':not'.length)).join(', '));
    // A key's own class (one per branch) and each wrapper's (one per level above it).
    expect(lists).toHaveLength((OWN_KEY_DEPTH * (OWN_KEY_DEPTH + 1)) / 2);
    for (const l of lists) expect(l).toBe(NOT_OWN_KEY.join(', '));
  });
});
