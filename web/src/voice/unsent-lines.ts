/**
 * The lines over the composer about takes that did not become a message: `Heard, not sent: "<words>"`,
 * or that the recording is kept and can be tried again (useVoiceConversation.ts makes them, the
 * conversation bar draws them).
 *
 * They are the page's, not a panel's: a session's panel is made anew when another session is shown,
 * and a line about what was said just before must still be there. Each line belongs to the session it
 * was said in and shows only there, or to none: a take that was open when the person left its session,
 * or that an earlier page left behind, is told wherever they are now.
 *
 * A later take never takes an earlier one's words off the screen: only past LINES_MAX lines shown
 * together the oldest goes, one without words first, never the one just added, which then says how many
 * went (`earlier`): their recordings are in Settings. Another session's lines do not count.
 */

import type { Unheard } from './unheard-takes';

/** Lines shown at once. */
export const LINES_MAX = 3;

export interface UnsentLine {
  id: number;
  note: string;
  /** What the take was heard to say; null when it was not heard, or held no words. */
  words: string | null;
  /** It is about a sound nobody was heard talking in: the line goes when they next speak. */
  passing?: boolean;
  /** So many lines made room for this one: their recordings are with the others, in Recent recordings. */
  earlier?: number;
  /** The session it was said in; null: shown in whichever session is open. */
  sessionId: string | null;
}

export type UnsentLineText = Pick<UnsentLine, 'note' | 'words' | 'passing'>;

const NONE: readonly UnsentLine[] = [];

export class UnsentLines {
  private lines: readonly UnsentLine[] = [];
  /** The take each line is about, for hearing it again. */
  private takes = new Map<number, Unheard>();
  /** Lines whose take is being heard again. */
  private busy = new Set<number>();
  private lastId = 0;
  private listeners = new Set<() => void>();
  /** What each session was last given (shownIn). */
  private given = new Map<string, readonly UnsentLine[]>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Every line, oldest first (the same array until one changes). */
  all = (): readonly UnsentLine[] => this.lines;

  /**
   * The lines shown in `sessionId`, its own and no session's, oldest first: the same array until one of
   * them changes, so a line of another session's chat draws nothing in this one.
   */
  shownIn(sessionId: string): readonly UnsentLine[] {
    const now = this.lines.filter((l) => l.sessionId === null || l.sessionId === sessionId);
    const last = this.given.get(sessionId) ?? NONE;
    if (now.length === last.length && now.every((l, i) => l === last[i])) return last;
    if (now.length) this.given.set(sessionId, now);
    else this.given.delete(sessionId);
    return now.length ? now : NONE;
  }

  /** A new line about `take`; its id. */
  add(take: Unheard, text: UnsentLineText, sessionId: string | null): number {
    const id = ++this.lastId;
    this.takes.set(id, take);
    const line: UnsentLine = { ...text, id, sessionId };
    const all = [...this.lines, line];
    // The lines shown beside the new one: its session's and no session's (every line, for one of no session).
    const beside = () => all.filter((l) => sessionId === null || l.sessionId === null || l.sessionId === sessionId);
    for (let shown = beside(); shown.length > LINES_MAX; shown = beside()) {
      const gone = shown.slice(0, -1).find((l) => !l.words && !this.busy.has(l.id)) ?? shown[0]!;
      all.splice(all.indexOf(gone), 1);
      line.earlier = (line.earlier ?? 0) + 1 + (gone.earlier ?? 0);
      this.forget(gone.id);
    }
    this.set(all);
    return id;
  }

  /** The line `id` says something else now (its take was heard again); nothing when it is gone. */
  reword(id: number, text: UnsentLineText): void {
    if (!this.takes.has(id)) return;
    this.set(this.lines.map((l) => (l.id === id ? { ...text, id, sessionId: l.sessionId, ...(l.earlier ? { earlier: l.earlier } : {}) } : l)));
  }

  remove(id: number): void {
    if (!this.takes.has(id)) return;
    this.forget(id);
    this.set(this.lines.filter((l) => l.id !== id));
  }

  /** The person speaks in `sessionId`: the lines there about a sound only go, but one being heard again stays for what comes of it. */
  spoke(sessionId: string): void {
    const stay = this.lines.filter((l) => !l.passing || this.busy.has(l.id) || (l.sessionId !== null && l.sessionId !== sessionId));
    if (stay.length === this.lines.length) return;
    for (const l of this.lines) if (!stay.includes(l)) this.forget(l.id);
    this.set(stay);
  }

  takeOf(id: number): Unheard | undefined {
    return this.takes.get(id);
  }

  /** The take of line `id` is heard again from now until the function returned is called; null when it already is, or the line is gone. */
  hearing(id: number): (() => void) | null {
    if (!this.takes.has(id) || this.busy.has(id)) return null;
    this.busy.add(id);
    return () => { this.busy.delete(id); };
  }

  private forget(id: number): void {
    this.takes.delete(id);
    this.busy.delete(id);
  }

  private set(lines: readonly UnsentLine[]): void {
    this.lines = lines;
    for (const listener of this.listeners) listener();
  }
}

/** What a line says: its note, and how many lines made room for it. */
export const lineWords = ({ note, earlier }: Pick<UnsentLine, 'note' | 'earlier'>): string =>
  !earlier ? note : `${note} ${earlier === 1 ? '1 earlier one is' : `${earlier} earlier ones are`} in Settings, under Recent recordings.`;

/** The page's lines. */
export const unsentLines = new UnsentLines();
