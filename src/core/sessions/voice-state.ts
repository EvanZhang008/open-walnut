/**
 * What a voice message to Main carries besides the words: the team's three lists as they stand now (needs
 * the user, working, waiting), so "what needs me" is answered in the first sentence with no lookup.
 *
 *   the phone's voice send ──▶ hint-send.ts, only for Main ──▶ voiceStateOf(live tasks)
 *                                                                │ which tasks: briefSectionRows, as the Brief's
 *                                                                ▼
 *   the `voice-state` hint:  the first time, and after a compaction   all three lists
 *                            later                                    only the lists that moved since
 *                            nothing moved                            nothing
 *
 * It is a message hint (hint-registry.ts), so what the session was last told is kept with its other hints. What is
 * kept is a digest of each list. Nothing in a line may move by itself (an age, a clock), or every message would
 * carry the lists again: the Brief's own lines say when an ask was last checked, these do not.
 *
 * Its bytes are bounded twice: SECTION_LIST_MAX tasks a list, and a budget a list for long titles and text in
 * scripts that take three bytes a letter. What does not fit is counted ("and 4 more"), never cut silently.
 */
import { createHash } from 'node:crypto';
import type { Task } from '../types.js';
import { wholeAskOf } from '../user-status.js';
import { experimentCache } from '../experimental-cache.js';
import { briefSectionRows, snoozedOf } from './brief.js';
import type { BriefSectionKey } from './brief-structure.js';

/** The phone talks to Main from the Chat page, and its voice messages carry this. */
export const voiceCentralFlag = experimentCache('voice_central');

export interface VoiceStateList { key: BriefSectionKey; text: string; digest: string }
export type VoiceState = readonly VoiceStateList[];

const HEADINGS: ReadonlyArray<{ key: BriefSectionKey; heading: string; words: number; bytes: number }> = [
  // What needs the user is what is asked for most: its words go in nearly whole, and it has half the room.
  { key: 'needs', heading: 'Needs the user', words: 120, bytes: 1_800 },
  { key: 'working', heading: 'Working', words: 60, bytes: 1_000 },
  { key: 'waiting', heading: 'Waiting', words: 60, bytes: 800 },
];
/** The most the three lists may take together, their headings included. */
export const VOICE_STATE_MAX_BYTES = HEADINGS.reduce((sum, h) => sum + h.bytes, 0);
const TITLE_MAX = 60;

const bytesOf = (s: string): number => Buffer.byteLength(s, 'utf8');
const clip = (v: string, max: number): string => {
  const flat = v.replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : flat;
};

function wordsOf(key: BriefSectionKey, t: Task, max: number): string {
  const s = t.user_status;
  if (key === 'needs') return `${clip(s?.ask ? wholeAskOf(s) : 'needs the user', max)}${s?.unverified ? ' (may be done already)' : ''}`;
  if (key === 'working') return clip(s?.now ?? '', max);
  const until = snoozedOf(t)?.until;
  if (until) return `put aside until ${until}`;
  const on = s?.waitingOn ?? s?.now;
  return on ? `on ${clip(on, max)}` : '';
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
    let left = bytes - bytesOf([head, ...tail, `- and ${total} more`].join('\n')) - 2;
    const lines: string[] = [];
    for (const { task } of rows) {
      const said = wordsOf(key, task, words);
      const line = `- ${clip(task.title, TITLE_MAX)} [${task.id}]${said ? `: ${said}` : ''}`;
      left -= bytesOf(line) + 1;
      if (left < 0) break;
      lines.push(line);
    }
    const hidden = total - lines.length;
    const text = total === 0 && !tail.length ? `${heading}: nothing.` : [head, ...lines, ...(hidden ? [`- and ${hidden} more`] : []), ...tail].join('\n');
    return { key, text, digest: createHash('sha256').update(text).digest('base64url').slice(0, 10) };
  });
}

const SAID_FIRST = 'the user\'s team now, from Walnut\'s live record. Answer what is asked about it from here in your first sentence, with no lookup; '
  + 'look up only what is not here (finished work, details). It comes again only when it moves.';
const SAID_MOVED = 'the user\'s team moved since you last had these lists; one not here is as it was.';

/** What the hint compares: a digest of each list. */
export function voiceStateIdentity(state: VoiceState): string {
  return state.map((l) => `${l.key}:${l.digest}`).join('|');
}

/** The hint's text: every list, or with `told` (its identity as the session last heard it) the ones that moved. */
export function voiceStateText(state: VoiceState, told?: string): string {
  const had = new Set(told?.split('|') ?? []);
  const lists = state.filter((l) => !had.has(`${l.key}:${l.digest}`));
  return [told === undefined ? SAID_FIRST : SAID_MOVED, ...lists.map((l) => l.text)].join('\n');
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
