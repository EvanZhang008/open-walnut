/**
 * The task NOTE's canonical sections and their parser: pure, so a reader (task_get's deliverable
 * line, the progress view, the stale-note check) needs no part of the session hooks.
 *
 * A note has two parts. The six sections are the turn-end summary's: it rewrites them every turn and
 * must shorten them past the budget (note-budget.ts). Everything from the "## Kept Entries" header to
 * the end is the writers': entries added with an append (task_note_write mode append, the Note box's
 * "add a line", a plugin), which the summary never sees, rewrites or shortens. 2026-12-15: an agent's
 * appended, dated entries landed in the Work Log (the last section) and the next summaries folded them
 * into one line each, with no mark and nothing kept.
 */

/** The header that starts the kept entries; it and everything after it is kept word for word. */
export const KEPT_ENTRIES_HEADER = '## Kept Entries';
const KEPT_HEADER_LINE_RE = /^## Kept Entries[^\S\n]*\r?$/;

/** The file in the task's memory folder that takes every line a summary took out of a section it shortened. */
export const NOTE_LEFT_OUT_FILE = 'note-left-out.md';

/**
 * A note split into the summary's part (`managed`: the six sections and any text above them) and the
 * kept entries (the text under the header, as written; '' for none; `header` says the note has the
 * header at all). The header is the FIRST line that is exactly it, wherever it stands: no reading of the
 * text above it (a code fence, a quote) can hide it, so what was written under it is always read back as
 * kept (2026-12-15 review: a fence rule hid the header behind any odd number of fence lines, and the
 * entries were the Work Log's again). The cost: such a line typed inside a section makes the sections
 * after it kept text, which loses nothing.
 */
export function splitNote(note: string): { managed: string; entries: string; header: boolean } {
  const lines = note.split('\n');
  const i = lines.findIndex((l) => KEPT_HEADER_LINE_RE.test(l));
  if (i < 0) return { managed: note.trim(), entries: '', header: false };
  return { managed: lines.slice(0, i).join('\n').trim(), entries: lines.slice(i + 1).join('\n').replace(/^\s*\n/, '').trimEnd(), header: true };
}

/** A note put back together from splitNote's parts: the summary's part, then the kept entries as they were. */
export function joinNote(managed: string, entries: string): string {
  return [managed.trim(), entries.trim() ? `${KEPT_ENTRIES_HEADER}\n${entries.replace(/^\s*\n/, '').trimEnd()}` : ''].filter(Boolean).join('\n\n');
}

/**
 * The heading of a kept entry: its minute in UTC, said so. Entries of one note are written on several
 * machines (the main computer, a replica, a host away from it), each in its own zone: a local time with
 * no zone read as out of order by hours.
 */
export function entryHeading(now: Date): string {
  return `### ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
const ENTRY_HEADING_RE = /^### \d{4}-\d{2}-\d{2} \d{2}:\d{2}(?: UTC)?[^\S\n]*(?:\r?\n|$)/;

/**
 * An appended entry as it is stored: under its time, its own text as written (blank lines around it
 * aside). One that already starts with such a heading (a replica dated it) is left as it is.
 */
export function datedEntry(content: string, now: Date): string {
  const text = content.replace(/^(?:[^\S\n]*\r?\n)+/, '').trimEnd();
  return ENTRY_HEADING_RE.test(text) ? text : `${entryHeading(now)}\n${text}`;
}

/**
 * The note after an entry was appended: the entry, dated, at the end of the kept entries (the header is
 * added the first time). The ONE way an entry joins a note: every writer that appends goes through it
 * (tests/core/note-rewrite-keeps-ratchet.test.ts), so no entry lands in a section the summary rewrites.
 */
export function appendNoteEntry(note: string | undefined | null, content: string, now: Date = new Date()): string {
  const { managed, entries } = splitNote(note ?? '');
  const entry = datedEntry(content, now);
  return joinNote(managed, entries ? `${entries}\n\n${entry}` : entry);
}

/**
 * The note after a line of Walnut's own was added to the summary's part (a hook's "[date] Session: ..."
 * line, a routine's "did not run" notice): after the sections, before the kept entries, where the next
 * summary reads and folds it. Never an entry: nobody asked for it to be kept, and a notice repeated every
 * day would grow the kept entries with nothing to shorten them.
 */
export function appendToSections(note: string | undefined | null, line: string): string {
  const { managed, entries } = splitNote(note ?? '');
  return joinNote(managed ? `${managed}\n\n${line.trim()}` : line.trim(), entries);
}

/**
 * A replace written by anyone but the person editing the note itself (an agent's task_note_write, a
 * plugin): `content` sets the summary's part, and the kept entries stay as they were unless `content`
 * carries the kept header itself, which sets them too. 2026-12-15 review: a session that replaced the
 * note with its new plan took the user's added lines and another session's entries with it.
 */
export function replaceKeepingEntries(note: string | undefined | null, content: string): string {
  const next = splitNote(content);
  return joinNote(next.managed, next.header ? next.entries : splitNote(note ?? '').entries);
}

/**
 * The lines of `before` that `after` holds nowhere, word for word and in order. Section headers are not
 * lines of the writers. Empty when a rewrite only added or moved lines. Pure.
 */
export function linesLeftOut(before: string, after: string): string[] {
  const there = new Set(after.split('\n').map((l) => l.trim()));
  return before.split('\n').filter((l) => l.trim() && !SECTION_HEADER_LINE_RE.test(l) && !there.has(l.trim()));
}

/**
 * The sections that are a record: what was asked, the background, the references, the log. A line a
 * rewrite takes out of one is a detail gone, whatever the section's new length, so it is always kept
 * (session-hooks/builtins.ts assembleNote). The other two, Executive Summary and Progress, are the state
 * now: rewritten every turn by design, and kept only when the budget forces the summary to cut them.
 */
export const RECORD_SECTIONS: ReadonlySet<string> = new Set(['User Request', 'Context', 'References', 'Work Log']);

/** The six canonical NOTE sections, in render order. The NOTE is the task's single
 *  living document (design session 2026-07-18, replaces the summary+milestones pair):
 *  Executive Summary = for the human scanning; User Request = concise restatement of
 *  the user's request (intent, NOT a verbatim quote) + acceptance criteria (search
 *  entry point; rewritten on pivot with a "(pivoted from: …)" trace); Context =
 *  self-contained background, frozen once right; Progress = bulleted per-workitem lines
 *  with a bracketed status label ([DONE]/[WIP]/[TODO]/[BLOCKED]/[WAIT]); References =
 *  curated markdown-link list of every external artifact (ticket/issue/incident ids,
 *  PRs, docs) with its id AND title as plain text — the "find this task by that id"
 *  surface (added 2026-08-20, user request; OPTIONAL — old five-section notes keep
 *  parsing and the section renders only when present); Work Log = append-only
 *  did/found/result entries carrying every external ID and decision (never commit
 *  hashes, no timestamps).
 *  Renamed 2026-07-22: "Goal" → "User Request" (user feedback). Old notes with a
 *  "## Goal" header keep parsing (normalized to User Request on the next assemble). */
export const NOTE_SECTIONS = [
  'Executive Summary', 'User Request', 'Context', 'Progress', 'References', 'Work Log',
] as const;
export type NoteSection = (typeof NOTE_SECTIONS)[number];
const SECTION_HEADER_LINE_RE = /^##\s+(Executive Summary|User Request|Goal|Context|Progress|References|Work Log)\s*$/;

/** Split an existing NOTE into its canonical sections. Content before the
 *  first known "## <Section>" header (or a note with no headers at all — the
 *  pre-migration free-form case) is returned under `preamble`. Exported for tests. */
export function parseNoteSections(fullNote: string): { sections: Partial<Record<NoteSection, string>>; preamble: string; entries: string } {
  // The kept entries are no section's body: read with the last section, an entry holding a "## Progress"
  // line of its own became that section, and the Work Log swallowed the rest.
  const { managed: note, entries } = splitNote(fullNote);
  const sections: Partial<Record<NoteSection, string>> = {};
  // Header must be recognized at end-of-string too (`(?:\n|$)`): a note ending with
  // an empty section (`…\n## Work Log` after trim) otherwise leaves that header text
  // inside the previous section's body, and the next assemble fabricates a SECOND
  // `## Work Log` header — corruption that compounds on every fire.
  // "Goal" is the pre-2026-07-22 name of "User Request" — old notes keep parsing
  // and are silently normalized to the new header on the next assemble.
  const headerRe = /(?:^|\n)##\s+(Executive Summary|User Request|Goal|Context|Progress|References|Work Log)[^\S\n]*(?:\n|$)/g;
  const hits: { name: NoteSection; start: number; bodyStart: number }[] = [];
  for (let m = headerRe.exec(note); m; m = headerRe.exec(note)) {
    const name = (m[1] === 'Goal' ? 'User Request' : m[1]) as NoteSection;
    hits.push({ name, start: m.index, bodyStart: m.index + m[0].length });
  }
  const preamble = note.slice(0, hits.length ? hits[0].start : note.length).trim();
  for (let i = 0; i < hits.length; i++) {
    const end = i + 1 < hits.length ? hits[i + 1].start : note.length;
    const body = note.slice(hits[i].bodyStart, end).trim();
    // Duplicate headers (e.g. produced by the pre-fix EOF bug above): merge bodies
    // instead of last-wins, so the earlier section's content is never dropped.
    const prev = sections[hits[i].name];
    sections[hits[i].name] = prev && body ? `${prev}\n${body}` : (prev || body);
  }
  return { sections, preamble, entries };
}
