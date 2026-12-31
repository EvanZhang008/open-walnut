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
import { SESSION_MODE_IDS } from '../types.js';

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

/**
 * The record's mode is what a launch that named none came to (`modeFromLaunch`), and it asks: a
 * resume names none and decides again. That 'default' may be a placeholder or an unreadable host's
 * safe answer; named, it would hold for the session's whole life. Only where the mark says so: an
 * unmarked 'default' may be someone's choice from before the mark, and goes on asking.
 */
export function launchModeUnchosen(
  record: Pick<SessionRecord, 'modeChosen' | 'modeFromLaunch'> & { mode?: SessionMode },
): boolean {
  return record.modeFromLaunch === true && record.modeChosen !== true && record.mode === 'default';
}

/**
 * The mode a session made from `record` starts in (a fork, a rewind's copy, a side thread, a
 * retry, a restart in another folder): its source's. A start that names no mode takes the launch
 * mode (the engine's settings, else Walnut's Auto fallback: providers/claude-launch-mode.ts), so
 * a 'default' that was never named is left unnamed, as its source's own start was, and one that
 * was named (`modeChosen`: a start that named it, a mode change, a resume that kept it) is named.
 * Until 2026-12-25 every 'default' was left unnamed, from when naming none meant 'default': a copy
 * of a session set to Default started in the mode the settings name (Auto where they name none)
 * and no longer asked.
 *
 * An imported record whose placeholder a resume has since named is copied as Default while its
 * own resume still reads the settings: the copy asks where its source may not, never the reverse.
 */
export function inheritedMode(
  record: Pick<SessionRecord, 'modeChosen'> & { mode?: SessionMode },
): SessionMode | undefined {
  if (record.mode !== 'default') return record.mode || undefined;
  return record.modeChosen === true ? 'default' : undefined;
}

/**
 * What a record written before its start is confirmed says of the mode that start names: the mode,
 * and that it was named. The runner writes the same once the start is confirmed; a start that never
 * is (a timeout, a folder that is gone) leaves only this record, which a retry and a restart in
 * another folder read with {@link inheritedMode}, as a copy of a copy that has not started does.
 */
export function namedModeFields(mode: SessionMode | undefined): { mode?: SessionMode; modeChosen?: true } {
  if (!mode) return {};
  return SESSION_MODE_IDS.includes(mode) ? { mode, modeChosen: true } : { mode };
}
