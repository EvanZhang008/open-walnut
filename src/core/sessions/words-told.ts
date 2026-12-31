/**
 * What a readback gave a conversation of the user's messages (whole, or left out), kept beside the record that it was
 * told (`hintState.told['user-words'].readBack`), so the next compaction may give one of them back as a line
 * (user-words-readback.ts WordsRule.readBack). Written only by what records a readback that left the server:
 * the compaction hooks once every part is out (open-items.ts), or the message that carried it (hints/hint-send.ts).
 *
 * It is the one thing that lets a message come as a line: with no list, every message is whole. A message is in it
 * only if that readback was made from it, so one he wrote since, or to another session of the task meanwhile, is not.
 *
 * It holds for that one conversation, whose id it carries: under another id (a rename or a copy, by an older release
 * too) it says nothing. A new one under the same record, a removed message that may have
 * carried the words, and an in-place rewind leave it holding nothing: the first two at the doors where a notice's
 * fixed sentence is forgotten (hints/standing-lines.ts withoutStandingLines drops both in one write, so no door can
 * forget the one and keep the other), the rewind by its count. Every message then comes whole once more. So does a
 * record from before the list, and one an older release wrote since. Which queued message carried his words is not
 * kept, so any removed one drops the list: the cost is one whole readback.
 */
import type { SessionHintState, SessionHintTold, SessionRecord } from '../types.js';
import { USER_WORDS_HINT } from '../hints/hint-origin.js';

type Conversation = Partial<Pick<SessionRecord, 'claudeSessionId' | 'inPlaceRewinds'>>;
const rewindsOf = (record: Conversation): number => record.inPlaceRewinds?.length ?? 0;

/** The list as the record keeps it. `record`: as it was when the readback was composed, so a rewind since then voids it. */
export function readBackNote(ids: Record<string, string> | undefined, record: Conversation): SessionHintTold['readBack'] {
  if (!ids || !record.claudeSessionId) return undefined;
  const rewinds = rewindsOf(record);
  return { sid: record.claudeSessionId, ids, ...(rewinds ? { rewinds } : {}) };
}

/** The list a told record holds, if this conversation still holds what it names. */
export function readBackHeld(told: Pick<SessionHintTold, 'readBack'> | undefined, record: Conversation): Record<string, string> | undefined {
  const kept = told?.readBack;
  return kept && !!kept.sid && kept.sid === record.claudeSessionId && (kept.rewinds ?? 0) === rewindsOf(record) ? kept.ids : undefined;
}

/** `state` without the list: the same object when it holds none. */
export function withoutReadBack(state: SessionHintState | undefined): SessionHintState | undefined {
  const told = state?.told[USER_WORDS_HINT];
  if (!state || !told || !(told.readBack || told.prior?.readBack)) return state;
  const { readBack: _list, prior, ...rest } = told;
  const next: SessionHintTold = rest;
  if (prior) { const { readBack: _before, ...before } = prior; next.prior = before; }
  return { ...state, told: { ...state.told, [USER_WORDS_HINT]: next } };
}
