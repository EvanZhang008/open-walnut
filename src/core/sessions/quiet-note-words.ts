/**
 * How a held note's words are quoted in the notice it rides (quiet-notes.ts renderQuietNotes), and read
 * back from it (lost-words.ts: a note lost with its row goes back to its sender). One file, so the two
 * never part.
 */
export const QUIET_NOTES_OUTCOME = 'quiet-notes';

/** A note's head line: when it was sent, and its title. */
export function noteHead(at: number, title?: string): string {
  return `${new Date(at).toISOString().slice(11, 16)} UTC${title ? ` \u00b7 ${title.replace(/\s+/g, ' ').trim()}` : ''}`;
}
/** A line of a note, quoted: no line of the sender's reads as Walnut's. */
export const quoteLine = (l: string): string => (l ? `> ${l}` : '>');

/** The titled notes a quiet-notes notice quotes, and the start of the id of the session that sent them (its handle, "Title [1a2b3c4d]"). */
export function quotedNotes(body: string): Array<{ title: string; text: string; by?: string }> {
  const by = /^(?:A note|\d+ notes) from .*\[([0-9a-f]{8})\] asked for no reply/.exec(body.split('\n', 1)[0])?.[1];
  const out: Array<{ title: string; lines: string[] }> = [];
  let on = false;
  for (const l of body.split('\n')) {
    const head = /^\d\d:\d\d UTC(?: \u00b7 (.+))?$/.exec(l);
    if (head) { on = !!head[1]; if (on) out.push({ title: head[1], lines: [] }); }
    else if (on && l.startsWith('>')) out.at(-1)!.lines.push(l.replace(/^> ?/, ''));
  }
  return out.map((n) => ({ title: n.title, text: n.lines.join('\n').trim(), ...(by ? { by } : {}) })).filter((n) => n.text);
}
