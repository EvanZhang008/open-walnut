/**
 * Settle the open letters Walnut wrote itself that nobody needs any more (2026-11-02, the user's org
 * review: "the letters about a problem Walnut no longer raises must take care of themselves"; four
 * "Let ... use the Mac?" letters were closed by hand after tasks on his own hosts stopped needing a
 * grant). Each kind says how it knows (registry.ts, `stillNeeded`); this runs the checks and settles
 * (archivedReason 'settled', one plain line) every open, unanswered letter whose kind says so.
 *
 * Runs at boot and on the letter re-check's clock (sessions/letter-recheck.ts). Older letters
 * without the kind mark are found by their English shape (`matchesUnmarked`), and an open letter of a
 * kind Walnut sends no more (retired.ts) is settled too.
 */
import { log } from '../../../logging/index.js';
import type { Task } from '../../types.js';
import type { LetterRecord } from '../types.js';
import { walnutLetterLanguage } from './languages.js';
import type { StillNeededContext } from './kind.js';
import { kindOfLetter } from './registry.js';
import { retiredKindOf } from './retired.js';

/** What a kind's check reads: the letter language, the time, and each task once per pass. */
async function stillNeededContext(now: number): Promise<StillNeededContext> {
  const tasks = new Map<string, Promise<Task | undefined>>();
  return {
    lang: await walnutLetterLanguage(),
    now,
    task: (id) => {
      let t = tasks.get(id);
      if (!t) {
        t = import('../../task-manager.js').then((m) => m.listTasksByIds([id])).then(([one]) => one).catch(() => undefined);
        tasks.set(id, t);
      }
      return t;
    },
  };
}

/**
 * Why nobody needs this Walnut letter any more (its kind's check, in the letter language), or null
 * while it may still be needed, its kind has no check, or the check failed. agentReply asks it
 * before reopening an archived letter: a turn on a letter whose matter is over goes on its thread
 * and leaves it archived (2026-11-29, a renewed certificate's letter back in the inbox).
 */
export async function walnutLetterDoneReason(letter: LetterRecord, now = Date.now()): Promise<string | null> {
  const rule = kindOfLetter(letter)?.stillNeeded;
  if (!rule || !('check' in rule)) return null;
  try {
    return await rule.check(letter, await stillNeededContext(now));
  } catch (err) {
    log.notif.warn('human-inbox: a Walnut letter check failed; kept', { letterId: letter.id, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

export async function settleUnneededWalnutLetters(now = Date.now()): Promise<Array<{ id: string; reason: string }>> {
  const { listLetters, settleLettersWhere } = await import('../store.js');
  const open = (await listLetters({ archived: false })).letters.filter((l) => !l.answered && !l.archived);
  const ctx = await stillNeededContext(now);
  const reasons = new Map<string, string>();
  for (const letter of open) {
    // A kind Walnut sends no more (retired.ts): what it asked about is not raised with the user now.
    const retired = retiredKindOf(letter);
    if (retired) { reasons.set(letter.id, retired.settleReason[ctx.lang]); continue; }
    const rule = kindOfLetter(letter)?.stillNeeded;
    if (!rule || !('check' in rule)) continue;
    try {
      const why = await rule.check(letter, ctx);
      if (why) reasons.set(letter.id, why);
    } catch (err) {
      log.notif.warn('human-inbox: a Walnut letter check failed; kept', { letterId: letter.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (!reasons.size) return [];
  // Under the store's lock: one answered or closed since is skipped there.
  const settled = await settleLettersWhere((l) => reasons.get(l.id) ?? null);
  if (settled.length) log.notif.info('human-inbox: settled Walnut letters nobody needs any more', { letters: settled });
  return settled;
}
