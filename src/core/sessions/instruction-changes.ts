/**
 * What each reworded sentence of the default instructions was: the same rule in other words, or a
 * changed rule. Whoever edits a sentence adds one entry here, in the same change.
 *
 * A running session is told what changed in its default instructions (instruction-notice.ts). In 12
 * hours of 2026-12-23, 97 sessions got 156 such notices, about 480,000 characters, most of them
 * rewordings that changed no rule. Only the author knows which is which, so the author says it:
 *
 *  - `wording: [from, to]`: the sentence `from` now reads `to` and asks the same. No running session
 *    is told. One sentence split in two, or two joined, is a run: hashes joined by "+". Neither side
 *    is ever empty: a sentence added or taken out is always a change of meaning.
 *  - `meaning` and `why`: the sentence now asks something else. Sessions get the new sentence with
 *    this reason (at most WHY_MAX_BYTES), never the old one.
 *
 * A change with no entry counts as a change of meaning: a forgotten entry costs a notice, never a rule.
 *
 * Nobody computes a hash by hand: `bun scripts/instruction-changes.ts` (and the test
 * tests/core/sessions/instruction-changes-guard.test.ts, as a printed hint that never fails for a
 * missing entry) prints both entries ready to paste for every changed sentence; then `bun scripts/instruction-changes.ts --write`.
 * An entry may stand anywhere, best beside the ones for the same block: only entries that name one same
 * sentence must be in order of time (a wording that changed twice is two entries, applied one after the
 * other). So when two authors add entries at once, a merge that keeps both sides is right in either
 * order. Entries are never edited or removed: a session weeks old still holds the first wording.
 *
 * A mark says nothing once its older wording is back in the text: sessions on the newer one are told. If
 * putting it back changed no rule either, that is one more entry, the other way round.
 *
 * The user's own text (USER.md, a role's instructions) is marked where it is saved instead: `wording_only`
 * on memory_write and org_node_edit (saved-wording.ts).
 */

/** A sentence, or a run of them, in the words it had and the words it has: sentence hashes (instruction-wording.ts). */
export type WordingMark = readonly [from: string, to: string];

export type InstructionChange = { readonly on: string } & (
  | { readonly wording: WordingMark }
  | { readonly meaning: string; readonly why: string }
);

/** The most a `why` may take, in UTF-8 bytes: one clause. */
export const WHY_MAX_BYTES = 120;

export const INSTRUCTION_CHANGES: readonly InstructionChange[] = [
  { on: '2026-12-24', meaning: '3f44d2b9a661', why: 'the user, of a line without it: be specific, "you asked: ...", so that I am clear' },
];
