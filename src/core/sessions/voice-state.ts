/**
 * What a voice message to Main carries besides the words: the team's three lists as they stand now (needs
 * the user, working, waiting), so "what needs me" is answered in the first sentence with no lookup.
 *
 *   the phone's voice send ──▶ hint-send.ts, only for Main ──▶ voiceStateOf(live tasks)
 *                                                                │ which tasks: briefSectionRows, as the Brief's
 *                                                                ▼
 *   the `voice-state` hint:  the first time, and after a compaction   all three lists
 *                            later                                    only the lists that moved since, with
 *                                                                     the count each had: "Waiting (10, was 11)"
 *                            nothing moved                            nothing
 *
 * It is a message hint (hint-registry.ts), so what the session was last told is kept with its other hints. What is
 * kept is a digest and the count of each list. Nothing in a line may move by itself (an age, a clock), or every message would
 * carry the lists again: the Brief's own lines say when an ask was last checked, these do not.
 *
 * Its bytes are bounded twice: SECTION_LIST_MAX tasks a list, and a budget a list, in which so many titles fit in a
 * script that takes three bytes a letter. The words after the titles get what is left: a long list has shorter ones.
 * What still does not fit is counted ("and 4 more"), never cut silently.
 */
import { createHash } from 'node:crypto';
import type { Task } from '../types.js';
import { wholeAskOf } from '../user-status.js';
import { experimentCache } from '../experimental-cache.js';
import { briefSectionRows, snoozedOf, type BriefRow } from './brief.js';
import type { BriefSectionKey } from './brief-structure.js';

/** The phone talks to Main from the Chat page, and its voice messages carry this. */
export const voiceCentralFlag = experimentCache('voice_central');

export interface VoiceStateList { key: BriefSectionKey; text: string; digest: string; count: number }
export type VoiceState = readonly VoiceStateList[];

const HEADINGS: ReadonlyArray<{ key: BriefSectionKey; heading: string; words: number; bytes: number }> = [
  // What needs the user is what is asked for most: its words go in nearly whole, and it has the most room.
  { key: 'needs', heading: 'Needs the user', words: 120, bytes: 3_000 },
  { key: 'working', heading: 'Working', words: 40, bytes: 2_200 },
  { key: 'waiting', heading: 'Waiting', words: 40, bytes: 2_200 },
];
/** The most the three lists may take together, their headings included. */
export const VOICE_STATE_MAX_BYTES = HEADINGS.reduce((sum, h) => sum + h.bytes, 0);
const TITLE_MAX = 60;
/** Words shorter than this say nothing: past it, tasks are left out instead. */
const WORDS_MIN = 10;

const bytesOf = (s: string): number => Buffer.byteLength(s, 'utf8');
const clip = (v: string, max: number): string => {
  const flat = v.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : flat;
};

function wordsOf(key: BriefSectionKey, t: Task, max: number): string {
  const s = t.user_status;
  if (key === 'needs') return `${clip(s?.ask ? wholeAskOf(s, max) : 'needs the user', max)}${s?.unverified ? ' (may be done already)' : ''}`;
  // Its session's words are of a turn that is over, often of before the work that runs now.
  if (key === 'working') return s?.now ? `${s.reportBy === 'self' ? 'last said: ' : ''}${clip(s.now, max)}` : '';
  const until = snoozedOf(t)?.until;
  if (until) return `put aside until ${until}`;
  return clip(s?.waitingOn ?? s?.now ?? '', max);
}

/** The lines that fit in `room` bytes, each with at most `max` letters of words. */
function linesOf(key: BriefSectionKey, rows: readonly BriefRow[], max: number, room: number): string[] {
  const lines: string[] = [];
  let left = room;
  for (const { task } of rows) {
    const said = wordsOf(key, task, max);
    const line = `- ${clip(task.title, TITLE_MAX)} [${task.id}]${said ? `: ${said}` : ''}`;
    left -= bytesOf(line) + 1;
    if (left < 0) break;
    lines.push(line);
  }
  return lines;
}

/** The three lists of `owner`'s team now. Pure. */
export function voiceStateOf(owner: Task, tasks: readonly Task[]): VoiceState {
  const found = briefSectionRows(owner, tasks);
  return HEADINGS.map(({ key, heading, words, bytes }) => {
    const { rows, more } = found[key];
    const total = rows.length + more;
    const head = `${heading} (${total}):`;
    const tail = key === 'needs' && found.toLook ? [`- ${found.toLook} more only to read, nothing asked`] : [];
    // Room for "- and N more", whether or not it is needed.
    const room = bytes - bytesOf([head, ...tail, `- and ${total} more`].join('\n')) - 2;
    let lines: string[] = [];
    for (let max = words; max >= WORDS_MIN && lines.length < rows.length; max -= 5) lines = linesOf(key, rows, max, room);
    const hidden = total - lines.length;
    const text = total === 0 && !tail.length ? `${heading}: nothing.` : [head, ...lines, ...(hidden ? [`- and ${hidden} more`] : []), ...tail].join('\n');
    return { key, text, digest: createHash('sha256').update(text).digest('base64url').slice(0, 10), count: total };
  });
}

const SAID_FIRST = 'the user\'s team now, from Walnut\'s live record. Answer what is asked about it from here in your first sentence, with no lookup; '
  + 'look up only what is not here (finished work, details). It comes again only when it moves.';
const SAID_MOVED = 'the user\'s team moved since you last had these lists; one not here is as it was.';

/** What the hint compares: a digest of each list. Its count goes with it, so the next one can say what it was. */
export function voiceStateIdentity(state: VoiceState): string {
  return state.map((l) => `${l.key}:${l.digest}:${l.count}`).join('|');
}

/** The list with the count it had when the session last heard it, when that is another one. */
function movedText({ text, count }: VoiceStateList, was: string | undefined): string {
  if (!was || was === String(count)) return text;
  return count || text.includes('\n') ? text.replace(`(${count})`, () => `(${count}, was ${was})`) : text.replace(/\.$/, () => ` (was ${was}).`);
}

/** The hint's text: every list, or with `told` (its identity as the session last heard it) the ones that moved. */
export function voiceStateText(state: VoiceState, told?: string): string {
  if (told === undefined) return [SAID_FIRST, ...state.map((l) => l.text)].join('\n');
  const had = new Map(told.split('|').map((one) => one.split(':')).map(([key, digest, count]) => [key, { digest, count }]));
  const moved = state.filter((l) => had.get(l.key)?.digest !== l.digest);
  return [SAID_MOVED, ...moved.map((l) => movedText(l, had.get(l.key)?.count))].join('\n');
}

/** The lists for a voice message to `task`: Main's only, while the experiment is on. Null else. Never throws. */
export async function voiceStateFor(task: Task | undefined | null): Promise<VoiceState | null> {
  if (task?.org_role !== 'main' || !(await voiceCentralFlag.on())) return null;
  try {
    // The store's own rows, read only, as the Brief's hint reads them.
    const { taskStoreSnapshot } = await import('../task-manager.js');
    return voiceStateOf(task, await taskStoreSnapshot());
  } catch {
    return null;
  }
}
