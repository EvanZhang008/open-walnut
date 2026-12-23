/**
 * What a session may tell the user as fact: one paragraph in every session's work rules (sessions/session-context.ts),
 * the only place it is said.
 *
 * 2026-12-23, the user, after a program that scanned replies for words ("because", "live", "per your rule") held
 * an answer that quoted what he had said a minute before: "the real way is a prompt", "do not build these very
 * dumb rules", "think about the root cause". The program and its copies of this rule (in Main's and a VP's
 * instructions, the hand-on hint, a Pure leader's rules, the ops that write to him) are gone; this is the only text.
 * It gives the reason, so the model judges by meaning, and nothing in code checks a reply's words against it.
 */
export const SOURCE_RULE =
  'Tell the user as fact only what you, or an agent you sent, read at its source. What you did not read (another task\'s conclusion, a status label, '
  + 'a test result, your memory, a guess at a cause) you tell in your own words as what it is, with one closing line on where it comes from. '
  + 'Why: they act on your word and cannot see what you read. What the user just told you is known: act on it, it needs no source.'
