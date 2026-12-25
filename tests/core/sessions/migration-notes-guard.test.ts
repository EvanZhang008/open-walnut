/**
 * Guard of the migration notes (src/core/sessions/migration-notes.ts).
 *
 * The class: an experiment rewords the Threads rules a running session holds (session-context.ts runs
 * them through flag-gated swappers: withSaid and the rest), and the session is told
 * the new clauses but never what they mean for the threads it already has (2026-12-16, the user asked
 * for "a clear migration instruction" for every session still on the old rules).
 *
 * - every swapper the Threads rules are built with, enumerated from the source, has a registry entry
 *   or a reason here why its change needs no note; a NEW swapper fails until it has one of the two;
 * - every entry names real experiments, a fixed marker (a thread-rules.ts *_MARK) that opens a rule its
 *   swapper really adds, and a text under the cap with no blank line (a blank line would split it from
 *   its notice part, instruction-hook-parts.ts).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EXPERIMENTAL_FEATURES, GRADUATED_THREADS_EXPERIMENTS } from '../../../src/core/experimental.js';
import { MIGRATION_NOTES, MIGRATION_NOTE_MAX_BYTES } from '../../../src/core/sessions/migration-notes.js';
import * as context from '../../../src/core/sessions/session-context.js';
import * as rules from '../../../src/core/org/thread-rules.js';

const ROOT = path.resolve(__dirname, '../../..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/core/sessions/session-context.ts'), 'utf8');

/** Swappers whose change of the rules says all a running session must know, with the reason. */
const NO_NOTE: Record<string, string> = {
  withCardRead: 'threads_card_full leaves out sentences Walnut now says itself; nothing for the session to change',
  withNodeCloses: 'it lets the node close a finished thread; existing threads need nothing',
};

/** Every with<Name>( called in the prompt builder: the swappers the Threads rules run through. */
const swappers = [...new Set([...SOURCE.matchAll(/\b(with[A-Z][A-Za-z]*)\(/g)].map((m) => m[1]!))];

describe('migration notes guard', () => {
  it('finds the swappers it guards', () => {
    expect(swappers).toEqual(expect.arrayContaining(['withSaid', 'withCardRead', 'withNodeCloses']));
  });

  it('every swapper of the Threads rules has a migration note or a reason it needs none', () => {
    const noted = new Set(MIGRATION_NOTES.map((n) => n.swapper));
    const missing = swappers.filter((s) => !noted.has(s) && !(s in NO_NOTE));
    expect(missing, `add a migration note (src/core/sessions/migration-notes.ts) or a reason in NO_NOTE for: ${missing.join(', ')}`).toEqual([]);
    // No stale reasons and no reason for a swapper that has a note.
    for (const s of Object.keys(NO_NOTE)) {
      expect(swappers, `${s} is no longer called in session-context.ts: drop its reason`).toContain(s);
      expect(noted.has(s), `${s} has a note and a reason`).toBe(false);
    }
  });

  it('every entry names real experiments, a swapper that adds its rule, and a short text', () => {
    const ids = new Set([...EXPERIMENTAL_FEATURES.map((f) => f.id as string), ...GRADUATED_THREADS_EXPERIMENTS]);
    const seen = new Set<string>();
    for (const n of MIGRATION_NOTES) {
      expect(seen.has(n.id), `duplicate id ${n.id}`).toBe(false);
      seen.add(n.id);
      expect(n.flags.length).toBeGreaterThan(0);
      for (const f of n.flags) expect(ids.has(f), `${n.id}: ${f} is not in src/core/experimental.ts`).toBe(true);
      expect(Buffer.byteLength(n.text, 'utf8'), `${n.id}: text over the cap`).toBeLessThanOrEqual(MIGRATION_NOTE_MAX_BYTES);
      expect(n.text).not.toMatch(/\n/);
      expect(n.rule.length).toBeGreaterThan(20);
      expect(n.rule).not.toMatch(/\n/);
      if (!n.swapper) {
        // Its rule is in every form, whatever the switches say.
        for (const [form, text] of Object.entries(context.THREADS_RULE_FORMS)) expect(text, `${n.id}: ${form}`).toContain(n.rule);
        continue;
      }
      expect(swappers, `${n.id}: ${n.swapper} is not called in session-context.ts`).toContain(n.swapper);
      expect(typeof (context as Record<string, unknown>)[n.swapper], `${n.id}: ${n.swapper} is not exported`).toBe('function');
      // The swapper's own body names the thread-rules.ts constant that is the entry's rule.
      const at = SOURCE.indexOf(`export const ${n.swapper} =`);
      expect(at, `${n.id}: ${n.swapper} is not defined in session-context.ts`).toBeGreaterThan(-1);
      const end = SOURCE.indexOf('\nexport ', at + 1);
      const body = SOURCE.slice(at, end < 0 ? undefined : end);
      // Its rule is a fixed marker (a *_MARK constant) that opens the rule the swapper puts in: a rewording
      // of the rest keeps it, so a session already on the rule is never told the note again (review N4).
      const marks = Object.entries(rules).filter(([k, v]) => k.endsWith('_MARK') && v === n.rule).map(([k]) => k);
      expect(marks.length, `${n.id}: its rule is no thread-rules.ts *_MARK constant`).toBeGreaterThan(0);
      const names = Object.entries(rules).filter(([k, v]) => !k.endsWith('_MARK') && typeof v === 'string' && v.startsWith(n.rule)).map(([k]) => k);
      expect(names.length, `${n.id}: no thread-rules.ts rule opens with ${marks.join(' or ')}`).toBeGreaterThan(0);
      expect(names.some((k) => body.includes(k)), `${n.id}: ${n.swapper} does not put in ${names.join(' or ')}`).toBe(true);
    }
  });
});
