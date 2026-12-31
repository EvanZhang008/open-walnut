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

/**
 * Other fields the log never keeps: a task's note a host delivered (offline-host-core.ts peerOfText), its envelope
 * and words, for the leader's notice only; and a create's idempotency key, which proves who asked (task-create-key.ts).
 */
const OTHER_FIELDS: Readonly<Record<string, readonly string[]>> = { delivery: ['peerOpen', 'peerWords'], 'task-create': ['createKey'] };

/** `record` as the conflict log may keep it: a chat message's words, and OTHER_FIELDS, as `<field>Chars`. Pure. */
export function withoutChatWords<R>(record: R): R {
  if (!record || typeof record !== 'object') return record;
  const r = record as Record<string, unknown>;
  const kind = typeof r.kind === 'string' ? r.kind : '';
  const fields = [WORDS_FIELDS[kind], ...(OTHER_FIELDS[kind] ?? [])].filter((f): f is string => !!f && typeof r[f] === 'string');
  if (!fields.length) return record;
  const out: Record<string, unknown> = { ...r };
  for (const f of fields) { delete out[f]; out[`${f}Chars`] = (r[f] as string).length; }
  return out as R;
}
