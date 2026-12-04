/**
 * A drained record copied into the leader's conflict log (a refused or given-up write, its change
 * attached: offline-handover.ts letter) keeps no person's chat words: the kinds below carry what
 * he typed into a session (the companion's `session-send-direct`, the host's `delivery` and
 * `resume`), already in that session's own transcript. Their words are replaced by their length,
 * so the log, which outlives the journal's record, never holds them. Every other kind is attached
 * as it is (a note's texts are the change the letter gives back).
 */

/** Record kinds whose words are a person's chat message, and the field that holds them. */
export const WORDS_FIELDS: Readonly<Record<string, 'text' | 'words'>> = {
  'session-send-direct': 'text',
  delivery: 'words',
  resume: 'words',
};

/** `record` as the conflict log may keep it: a chat message's words as `<field>Chars`. Pure. */
export function withoutChatWords<R>(record: R): R {
  if (!record || typeof record !== 'object') return record;
  const r = record as Record<string, unknown>;
  const field = typeof r.kind === 'string' ? WORDS_FIELDS[r.kind] : undefined;
  if (!field || typeof r[field] !== 'string') return record;
  const { [field]: words, ...rest } = r;
  return { ...rest, [`${field}Chars`]: (words as string).length } as R;
}
