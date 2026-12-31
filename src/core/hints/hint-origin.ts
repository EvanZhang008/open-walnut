/**
 * Whose words a message hint is, so that Settings can tell a built-in hint from a
 * user-defined one:
 *   - a built-in hint's text is Walnut's, the same in every Walnut;
 *   - a custom hint (Settings, Add a hint) is all the user's own.
 * No built-in carries a setting of the user's; `tests/core/hints/hint-origin.test.ts`
 * fails when one starts to.
 */

/** Every hint kind the registry defines (hint-registry.ts BUILT_IN), in its order. */
export const BUILT_IN_HINT_KINDS = ['question', 'rich-output', 'sent-from', 'voice-state', 'voice-reply', 'voice-interrupted', 'object-context', 'user-away', 'user-focus', 'brief', 'threads', 'threads-tidy', 'threads-held', 'threads-pile', 'hand-on', 'team-guidance', 'org-rules', 'user-words', 'still-lead', 'role-rules'] as const;

/** The hint that reads the user's own words back after a compaction whose hooks did not (sessions/user-words-readback.ts). */
export const USER_WORDS_HINT = 'user-words';
/** The hint that restates Main's or a lead's first rules after a compaction (org/role-rules.ts). */
export const ROLE_RULES_HINT = 'role-rules';

/**
 * Walnut text that rides a message outside the registry (no switch in Settings). `reply-language`
 * is a retired built-in hint (the reply language, later its correction after a drift): old rows still
 * carry it, an old config's override of it is ignored, and no custom hint may take its name.
 */
export const WALNUT_ONLY_KINDS = ['session-context', 'engine-switch', 'images', 'status-question-cut', 'reply-language'] as const;
