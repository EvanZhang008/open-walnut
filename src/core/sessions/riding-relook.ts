/**
 * A riding notice is read hours after it was written, so one that says how something STANDS is
 * looked at again as it rides (2026-12-28: 47 "Trigger cannot read" notices reached 23 tasks 7 to
 * 19 hours after the sign-in they named was back, some three times for one trigger).
 *
 * wake-policy.ts holds every notice that asks nothing (NOTICE_RIDES) until the session's next
 * message, which may be days away. A notice of an event ("the task moved at 10:02") is as true then
 * as when it was written. One of a state ("this watch cannot read") may be over, or told twice. Each
 * kind is on exactly one list here: RELOOKS writes it from the state as it is now, or drops it;
 * RIDES_AS_WRITTEN says why its words stay true. tests/core/sessions/riding-relook.test.ts fails
 * for a kind on neither, so a new one has to choose.
 *
 * Nothing is lost by a look that fails, or takes too long: the notice then rides as it was written.
 */
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js';
import { log } from '../../logging/index.js';
import { hintBlocksIn } from '../hints/hint-format.js';
import { parseWalnutMessage } from '../peers/walnut-message-tag.js';
import { partTimes, type Held } from './held-notices-store.js';
import { RIDING_NOTICES_KEY, renderRidingNotices } from './wake-policy.js';

/** A person's message can be waiting on this look: past it, the notices ride as they were written. */
const RELOOK_MAX_MS = 1_500;

export interface Relooked {
  /** What the notices read now, oldest first. Empty: news overtook them all. */
  texts: string[];
  /** Run once a message took the notices: what was dropped unread may be told again if it comes back. */
  onTaken?: () => Promise<void>;
}

/** Every held notice of one outcome for one session, oldest first, as they read now. */
export type Relook = (sessionId: string, outcome: string, texts: readonly string[]) => Promise<Relooked>;

const triggerState: Relook = async (sessionId, outcome, texts) =>
  (await import('../routines/trigger-notice-now.js')).triggerNoticesNow(sessionId, outcome, texts);

/** Notices of a state that can end before they are read: written again as they ride. */
export const RELOOKS: Readonly<Record<string, Relook>> = {
  check_unreadable: triggerState,
  check_machine_fault: triggerState,
};

const EVENT = 'says what happened once, which stays true';
const SUBTASK = 'how one turn of a subtask ended, with its last words; its lead reads where it stands now from the task';

/** The other notices that ride (wake-policy.ts NOTICE_RIDES), each with why its words need no second look. */
export const RIDES_AS_WRITTEN: Readonly<Record<string, string>> = {
  status: 'a move of a followed task; the holder of those lines keeps the newest per task (status-riding.ts)',
  stopped: SUBTASK,
  waiting: SUBTASK,
  blocked: SUBTASK,
  timeout: 'held only while its request is open (held-notices.ts whileOpen)',
  'org-update': 'a digest of changes, each with its time',
  'task-routing-policy': EVENT,
  moved: EVENT,
  'folder-moved': EVENT,
  restarted: EVENT,
  'handed-over': EVENT,
  'answer-withdrawn': EVENT,
  'quiet-notes': 'other senders\' words, kept as they wrote them',
  'note-dropped': EVENT,
  'note-held': 'taken back once the note it names is delivered (held-notices.ts forgetWaitingTells)',
  'topic-news': 'a topic\'s own lines, kept as they were posted',
  applied: EVENT,
  noop: EVENT,
  'switch-expired': EVENT,
  'move-expired': EVENT,
  adopted: EVENT,
  released: EVENT,
  'workspace-remade': EVENT,
};

function withoutHints(part: string): string {
  let rest = part;
  for (const block of hintBlocksIn(part)) rest = rest.replace(block, '');
  return rest.trim();
}

/** The outcome of a held row that is one notice of a RELOOKS kind (Walnut's hint blocks beside it aside), else null. */
function relookedOutcome(part: unknown): string | null {
  if (typeof part !== 'string') return null;
  const rest = withoutHints(part);
  const env = parseWalnutMessage(rest);
  const outcome = env?.raw === rest ? env.attrs.outcome : undefined;
  return outcome && Object.hasOwn(RELOOKS, outcome) ? outcome : null;
}

/**
 * The riding notices held under `key` as they read now (`held`: null when nothing is left to say).
 * Anything else held comes back as it is.
 */
export async function relookRiding(sessionId: string, key: string, v: Held): Promise<{ held: Held | null; onTaken?: () => Promise<void> }> {
  if (key !== RIDING_NOTICES_KEY || !v.parts?.length) return { held: v };
  const outcomes = v.parts.map(relookedOutcome);
  const kinds = [...new Set(outcomes.filter((o): o is string => !!o))];
  if (!kinds.length) return { held: v };
  let timer: AwakeTimer | undefined;
  try {
    const looks = await Promise.race([
      Promise.all(kinds.map(async (o) => ({ o, now: await RELOOKS[o](sessionId, o, v.parts!.filter((_, i) => outcomes[i] === o).map((p) => withoutHints(p as string))) }))),
      new Promise<never>((_, no) => { timer = setAwakeTimeout(() => no(new Error(`no answer in ${RELOOK_MAX_MS} ms`)), RELOOK_MAX_MS); }),
    ]);
    const times = partTimes(v);
    // Each kind's words stand where its newest notice stood; a hint beside a notice is its own word, and stays.
    const rows = v.parts.flatMap((part, i) => {
      if (!outcomes[i]) return [{ part, at: times[i] }];
      const texts = [...hintBlocksIn(part as string)];
      if (outcomes.lastIndexOf(outcomes[i]) === i) texts.push(...looks.find((l) => l.o === outcomes[i])!.now.texts);
      return texts.map((text) => ({ part: text as unknown, at: times[i] }));
    });
    const onTaken = async () => { for (const l of looks) await l.now.onTaken?.(); };
    if (!rows.length) return { held: null, onTaken };
    const parts = rows.map((r) => r.part);
    return { held: { ...v, parts, partsAt: rows.map((r) => r.at), text: renderRidingNotices(parts as string[], v.dropped ?? 0) }, onTaken };
  } catch (err) {
    log.session.warn('riding notices: not looked at again, they ride as written', { sessionId, kinds, error: err instanceof Error ? err.message : String(err) });
    return { held: v };
  } finally {
    timer?.clear();
  }
}
