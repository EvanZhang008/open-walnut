/**
 * The shape every letter Walnut writes itself is declared in (registry.ts lists them). A kind says
 * once: what it is, who sends it, how its words read in each letter language, and how Walnut knows
 * the letter is no longer needed, so the sweep (sweep.ts) can settle it when the thing it asked or
 * told about is gone (2026-11-02: "Let ... use the Mac?" letters outlived the rule that made them).
 *
 * The user's own words, task titles, host names, ids and anything a model or another program wrote
 * go into a template as given: only Walnut's fixed words are translated.
 */
import type { LetterAction, LetterRecord, LetterType } from '../types.js';
import type { Task } from '../../types.js';
import type { LetterLang } from './languages.js';

export interface RenderedLetter {
  subject: string;
  markdown: string;
  text?: string;
  actions?: LetterAction[];
}

export interface StillNeededContext {
  lang: LetterLang;
  now: number;
  /** The task, read once per sweep; undefined when it is gone. */
  task: (id: string) => Promise<Task | undefined>;
}

/**
 * How Walnut knows a letter of this kind is no longer needed: `check` answers with the one line the
 * user reads when it settles the letter (in `ctx.lang`), or null to keep it. `none` says why the kind
 * has no check here: it archives itself elsewhere, or it is a report with nothing to settle.
 */
export type StillNeededRule =
  | { check: (letter: LetterRecord, ctx: StillNeededContext) => Promise<string | null> }
  | { none: string };

/**
 * What makes another open letter the same matter as this kind's (the same machine, the same cause),
 * from Walnut or any sender, an agent's included: the store writes this kind's send into that letter
 * as a turn instead of a second letter (store.ts sendLetterOnce, letter-fold.ts). 2026-12-21: an
 * agent wrote "the Mac's battery is at 5%, change the charger", and 17 minutes later the battery
 * alert wrote "the Mac's battery is at 6%, plug it in" as a letter of its own.
 *   - `same`: whether an open letter (its subject and preview) is about this matter; `samples` are
 *     words another sender writes about it, for the guard (tests/core/walnut-letter-matter.test.ts).
 *   - `signIn`: its letter is a sign-in ask; the sign-in fold takes it (credential-ask.ts).
 *   - `none`: why no other letter can be about its matter.
 */
export type MatterRule =
  /**
   * `same` reads a letter's subject alone, what its sender says the letter is about: a report that
   * names the battery in its body is no battery letter (2026-12-22: a guard's report took a battery
   * alert in by its body).
   */
  | { same: (subject: string) => boolean; samples: readonly string[] }
  | { signIn: string }
  | { none: string };

export interface WalnutLetterKind<P = never> {
  /** Stable id; also the `createdByOp` prefix (`<id>:`) of the letters that carry one. */
  id: string;
  type: LetterType;
  /** The source files that send it (repo-relative): the ratchet holds every send site to this list. */
  callers: readonly string[];
  /** New letters carry `createdByOp` = `<id>:...`. */
  marked: boolean;
  /** Letters sent before the mark existed (English, by subject shape), or sent without one. */
  matchesUnmarked?: (letter: LetterRecord) => boolean;
  render: (lang: LetterLang, params: P) => RenderedLetter;
  /** Params the ratchet renders every language with. */
  samples: readonly P[];
  stillNeeded: StillNeededRule;
  /** Another open letter about the same thing takes this kind's send (MatterRule). */
  matter: MatterRule;
  /**
   * Required on a kind of type `info` (the ratchet holds it): when its letter is a report the user
   * asked for, so it is sent with `userAsked` (`asked`), and where it goes otherwise (`otherwise`: a
   * notice, or nothing). The inbox takes no other info letter (human-inbox/info-letter-rule.ts).
   */
  info?: { asked: string; otherwise: string };
}

/** Declare a kind (keeps its params type while the registry holds them all). */
export function letterKind<P>(kind: WalnutLetterKind<P>): WalnutLetterKind<P> {
  return kind;
}

/** The `createdByOp` a marked kind's letter is sent with. */
export function letterOpKey(kindId: string, ...parts: string[]): string {
  return [kindId, ...parts.map((p) => encodeURIComponent(p))].join(':');
}
