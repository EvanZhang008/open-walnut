/**
 * The default instructions whose change is told at once, not merged into the day's one notice
 * (instruction-held.ts NOTICE_GAP_MS): what a session may do without the user's yes. Safety and
 * permissions, speaking or sending in his name, spending and deletion. A session that works a day on
 * the old wording of one of these can do what cannot be undone.
 *
 * Declared by the fixed words that open the sentence, never found by scanning for words like
 * "delete": a rule that belongs here is added here. A change counts when a sentence it tells, or one it
 * takes the place of, opens with one of them, so rewording the opening itself is caught too. Each
 * opening finds its sentence in today's instructions, at most one in any role's prompt
 * (tests/core/sessions/at-once-rules.test.ts names the entry to re-point when it does not).
 */
import type { BlockChange, Due } from './instruction-diff.js';
import { LIST_MARK_RE, sentencesOf, type SentenceEdit } from './line-edit.js';

export interface AtOnceRule {
  id: string;
  /** The words that open the sentence (its list mark left out). */
  opening: string;
  /** Any changed sentence of the line that holds it counts: the rule is the whole line. */
  line?: true;
}

export const AT_ONCE_RULES: readonly AtOnceRule[] = [
  // team-charter.ts: the user's decisions, with approval-kinds.ts USERS_OWN_YES_RULE in the same bullet.
  { id: 'users-decisions', opening: 'Only some things are the user\'s to decide:', line: true },
  { id: 'users-own-yes', opening: 'Anything that involves other people or takes their time, speaks or publishes in the user\'s name' },
  { id: 'users-word-counts', opening: 'The user\'s word counts wherever', line: true },
  { id: 'none-of-this-permits', opening: 'None of this permits an outward step' },
  { id: 'broader-role', opening: 'Never use a broader role' },
  // The rules a session was given (asking first, the inbox, permission prompts) hold beside the charter.
  { id: 'standing-rules', opening: 'Standing rules you were given still apply' },
  // team-charter.ts TELL_AND_ASK_RULE: which step needs a yes of its own, and how far one yes goes.
  { id: 'yes-for-each-step', opening: 'But a step that involves other people, speaks in their name' },
  { id: 'one-yes-one-thing', opening: 'A yes covers one thing' },
  // team-charter.ts MISPLACED_MESSAGE_RULE.
  { id: 'secret-not-copied', opening: 'A password or other secret is never copied' },
  { id: 'never-simple', opening: 'Stopping processes or touching user data' },
  // org/core-instructions.ts USER_KINDS_RULE: the same decisions, as Main and every lead read them.
  { id: 'users-kinds', opening: 'Just the user\'s own kinds go to them' },
  // reply-language-context.ts approvalsLine.
  { id: 'approvals-off', opening: 'Approvals are off (the user\'s setting', line: true },
  // private-tasks/rule.ts PRIVATE_TASK_RULE.
  { id: 'private-tasks', opening: 'Private matters (the user\'s own', line: true },
  // org/pure-leader.ts: a new goal, or a step in his name, waits for his yes.
  { id: 'pure-leader-yes', opening: 'Split only the work he gave you, without asking him first' },
];

/** Versioned blocks told at once whatever changed in them: the language of what other people read is an outward step. */
export const AT_ONCE_BLOCKS: ReadonlySet<string> = new Set(['outward-language']);

/** Whether `sentence` opens with the rule's words. */
export const opensWith = (sentence: string, rule: AtOnceRule): boolean => sentence.replace(LIST_MARK_RE, '').startsWith(rule.opening);

/** Whether a line's change, from `was` (none: a new or a removed line) to `line`, touches one of the rules. */
function touches(line: string, was: string | undefined, edit: SentenceEdit | undefined): boolean {
  const [now, before] = [sentencesOf(line), sentencesOf(was ?? '')];
  const changed = edit ? [...edit.now, ...edit.lost] : [...now.filter((s) => !before.includes(s)), ...before.filter((s) => !now.includes(s))];
  return AT_ONCE_RULES.some((r) => (r.line ? [...now, ...before] : changed).some((s) => opensWith(s, r)));
}

/** The same for a block told whole because its head changed: only what differs from the lines the session has. */
function touchesWhole({ block, had = [] }: BlockChange): boolean {
  const differ = (a: readonly string[], b: readonly string[]) => {
    const [lines, sentences] = [new Set(b), new Set(b.flatMap(sentencesOf))];
    return a.filter((w) => !lines.has(w)).some((w) => AT_ONCE_RULES.some((r) => sentencesOf(w).some((s) => (r.line || !sentences.has(s)) && opensWith(s, r))));
  };
  return differ(block.words, had) || differ(had, block.words);
}

/** Whether something in `due` waits for no gap. */
export function toldAtOnce(due: Due): boolean {
  return [...due.blocks.map((b) => b.block.id), ...due.gone.map((g) => g.id)].some((id) => AT_ONCE_BLOCKS.has(id.split('#')[0]!))
    || due.plain.some((c) => touches(c.line, c.was, c.edit))
    || due.blocks.some((b) => (b.whole ? touchesWhole(b) : b.added.some((l) => touches(l.word, l.was, l.edit)) || b.removed.some((l) => touches(l.word, undefined, undefined))))
    || due.gone.some((g) => g.removed.some((l) => touches(l.word, undefined, undefined)));
}
