/**
 * The mode of a session Walnut imported is nobody's choice until someone changes it.
 *
 * A session started outside Walnut (a script on a host, a terminal) and imported by
 * external-session-import.ts gets a record before Walnut ever ran it. The record must name a
 * mode, and the import wrote 'default': a placeholder, not the mode its CLI ran with. Every
 * resume then named it (`--permission-mode default`), so a session that had run unattended
 * under the user's own settings (bypassPermissions) woke up asking Allow or Deny for any tool
 * not on an allow list. 2026-12-18: another task's note woke a month-old imported session; it
 * stopped on an MCP tool's prompt and sat in the user's Needs you for four hours.
 *
 * So a resume of such a record names no mode: the CLI reads the engine's settings on its host,
 * the ones the user set (providers/claude-launch-mode.ts). A mode someone picks afterwards (the
 * mode control, a mode change of any kind) is a choice and holds as on any other session.
 *
 * `modeFromImport` marks it: true from the import on, false once a mode is picked. It is set
 * wherever session-tracker.ts importSessionRecord writes a record with no mode named: an
 * import, and a lost record rebuilt from its transcript (session-record-recovery.ts), whose
 * mode is just as unknown. Rows imported before the mark existed carry the import's own note
 * and the placeholder itself.
 */
import type { SessionMode, SessionRecord } from '../types.js';

/** The note external-session-import.ts writes on every record it imports, and the rows from before
 *  the mark are known by. One writer, one reader: both here. */
export function importNoteFor(onRequest: boolean, origin: string): string {
  return `Imported ${onRequest ? 'on request' : 'automatically'} — started outside Walnut (${origin}).`;
}
const IMPORT_NOTE = /^Imported (automatically|on request) — started outside Walnut \(/;

export function importNoteOf(note: string | undefined): boolean {
  return typeof note === 'string' && IMPORT_NOTE.test(note);
}

/** The record's mode is the import's placeholder: a resume names no mode. */
export function importedModeUnchosen(
  record: Pick<SessionRecord, 'modeFromImport' | 'human_note'> & { mode?: SessionMode },
): boolean {
  if (record.modeFromImport != null) return record.modeFromImport === true;
  return record.mode === 'default' && importNoteOf(record.human_note);
}

/** What a mode someone picked writes beside it: an imported record's mode is a choice from now on. */
export function pickedModeFields(
  record: Pick<SessionRecord, 'modeFromImport' | 'human_note'> | null | undefined,
): Pick<SessionRecord, 'modeFromImport'> {
  if (!record) return {};
  return record.modeFromImport != null || importNoteOf(record.human_note) ? { modeFromImport: false } : {};
}
