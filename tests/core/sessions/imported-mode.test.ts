/**
 * An imported session's placeholder mode is nobody's choice: its resume names no mode, so the
 * CLI reads the engine's settings on its host (src/core/sessions/imported-mode.ts).
 *
 * 2026-12-18: a session a script started outside Walnut ran in bypassPermissions under the
 * user's settings. Its import wrote mode 'default'; every resume Walnut made named it, and a
 * note from another task woke it a month later into a permission prompt for an MCP tool.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-imported-mode'));

const launch = vi.hoisted(() => ({ choice: { mode: 'bypass', source: 'settings' } as Record<string, unknown> | null, asked: [] as unknown[][] }));
vi.mock('../../../src/providers/claude-launch-mode.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/providers/claude-launch-mode.js')>()),
  resolveClaudeLaunchMode: vi.fn(async (...args: unknown[]) => { launch.asked.push(args); if (!launch.choice) throw new Error('unreadable'); return launch.choice; }),
}));

import { importedModeUnchosen, pickedModeFields } from '../../../src/core/sessions/imported-mode.js';
import { recordedSessionMode } from '../../../src/core/sessions/acp-recorded-mode.js';
import { recordedModeToResume, resumeModeFor } from '../../../src/providers/claude-code-session.js';
import { importSessionRecord, getSessionByClaudeId, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { closeDb } from '../../../src/core/task-db.js';
import { _resetForTesting } from '../../../src/core/task-manager.js';
import { WALNUT_HOME } from '../../../src/constants.js';

const NOTE = 'Imported automatically — started outside Walnut (sdk-cli).';

beforeEach(() => {
  launch.choice = { mode: 'bypass', source: 'settings' };
  launch.asked = [];
  closeDb();
  closeSessionDb();
  _resetSessionTrackerForTesting();
  _resetForTesting();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
});
afterEach(() => {
  closeDb();
  closeSessionDb();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
});

describe('an imported session resumes under the engine settings, not its placeholder', () => {
  it('a record imported with no mode is marked, and its resume names no mode', async () => {
    const record = await importSessionRecord({
      claudeSessionId: 'a1b2c3d4-0000-4000-8000-000000000001', taskId: '', project: '',
      cwd: '/tmp/marina', human_note: NOTE, provider: 'cli',
    });
    expect(record.mode).toBe('default');
    expect(record.modeFromImport).toBe(true);
    const stored = await getSessionByClaudeId(record.claudeSessionId);
    expect(stored?.modeFromImport).toBe(true);
    expect(recordedModeToResume(stored!)).toBeUndefined();
    expect(recordedSessionMode(stored!).chosen).toBe(false);
  });

  it('a record imported with a mode named keeps it as a choice', async () => {
    const record = await importSessionRecord({
      claudeSessionId: 'a1b2c3d4-0000-4000-8000-000000000002', taskId: '', project: '', mode: 'bypass',
    });
    expect(record.modeFromImport).toBeUndefined();
    expect(recordedModeToResume(record)).toBe('bypass');
  });

  // The shape of the record that showed it (2026-12-18), from before the mark: the import's note,
  // the placeholder, and a modeChosen that Walnut's own resumes set by naming the placeholder.
  it('a row imported before the mark: its note and placeholder say so, whatever modeChosen says', () => {
    const legacy = { mode: 'default' as const, modeChosen: true, human_note: NOTE };
    expect(importedModeUnchosen(legacy)).toBe(true);
    expect(recordedModeToResume(legacy)).toBeUndefined();
    expect(importedModeUnchosen({ ...legacy, human_note: 'Imported on request — started outside Walnut (cli).' })).toBe(true);
  });

  it('the placeholder is settled by the engine settings on its host, never by Walnut\'s Auto fallback', async () => {
    const imported = { mode: 'default' as const, modeFromImport: true, host: 'devbox', cwd: '/tmp/marina' };
    // A settings layer names a mode: the resume names none, the CLI reads that one.
    expect(await resumeModeFor(imported)).toEqual({ unnamed: true });
    expect(launch.asked[0]).toEqual(['devbox', '/tmp/marina', undefined]);
    // No layer names one: Walnut would fall back to Auto, which nobody chose here: the engine's own default.
    launch.choice = { mode: 'auto', source: 'fallback', cli: 'auto' };
    expect(await resumeModeFor(imported)).toEqual({ mode: 'default', unnamed: false });
    // The settings could not be read: the safe default, never more.
    launch.choice = { mode: 'default', source: 'engine', degraded: true };
    expect(await resumeModeFor(imported)).toEqual({ mode: 'default', unnamed: false });
    launch.choice = null;
    expect(await resumeModeFor(imported)).toEqual({ mode: 'default', unnamed: false });
    // A session Walnut started reads no settings here: its record says.
    launch.asked = [];
    expect(await resumeModeFor({ mode: 'plan', modeChosen: true })).toEqual({ mode: 'plan', unnamed: false });
    expect(launch.asked).toEqual([]);
  });

  it('a session whose first start ran no CLI decides its mode again, unless someone chose one', async () => {
    // 2026-12-30: its host could not be read, so the record held the fallback 'default', and the retry ran in it.
    const unsent = { mode: 'default' as const, startRefused: { at: '2026-12-30T04:39:09.000Z', kind: 'start_not_sent' } };
    expect(await resumeModeFor(unsent)).toEqual({ unnamed: true });
    expect(await resumeModeFor({ ...unsent, mode: 'bypass', modeChosen: true })).toEqual({ mode: 'bypass', unnamed: false });
    // An older build wrote the mode a start named without the mark: it is not widened.
    expect(await resumeModeFor({ ...unsent, mode: 'plan' })).toEqual({ mode: 'plan', unnamed: false });
    // Once it ran a turn, its record says what it runs in.
    expect(await resumeModeFor({ ...unsent, firstTurnAt: '2026-12-30T05:00:00.000Z' })).toEqual({ mode: 'default', unnamed: false });
  });

  it('an old imported row is marked at its first resume, so the mode its CLI reports stays unchosen', async () => {
    const record = await importSessionRecord({ claudeSessionId: 'a1b2c3d4-0000-4000-8000-000000000003', taskId: '', project: '', mode: 'default', human_note: NOTE });
    expect(record.modeFromImport).toBeUndefined();
    expect(await resumeModeFor(record)).toEqual({ unnamed: true });
    await vi.waitFor(async () => expect((await getSessionByClaudeId(record.claudeSessionId))?.modeFromImport).toBe(true));
  });

  it('a mode someone picked holds, on an imported row and an old one', () => {
    expect(recordedModeToResume({ mode: 'default', modeChosen: true, human_note: NOTE, modeFromImport: false })).toBe('default');
    expect(recordedModeToResume({ mode: 'plan', human_note: NOTE })).toBe('plan');
    expect(pickedModeFields({ human_note: NOTE })).toEqual({ modeFromImport: false });
    expect(pickedModeFields({ modeFromImport: true })).toEqual({ modeFromImport: false });
  });

  it('a session Walnut started is untouched: its mode is the one its CLI ran with', () => {
    expect(recordedModeToResume({ mode: 'default', modeChosen: true })).toBe('default');
    expect(recordedModeToResume({ mode: 'default', human_note: 'My own note' })).toBe('default');
    expect(pickedModeFields({ human_note: 'My own note' })).toEqual({});
    // Walnut's own Auto fallback stays unpinned, as before.
    expect(recordedModeToResume({ mode: 'auto' })).toBeUndefined();
    expect(recordedModeToResume({ mode: 'auto', modeChosen: true })).toBe('auto');
  });
});

// Class guard: a Claude Code resume that derives its mode from the record by any other road
// pins the placeholder again. Every `resumeMode =` in the session runner goes through
// recordedModeToResume, and every mode change a person or agent makes writes the pick.
describe('every resume and every mode pick goes through the one rule', () => {
  const src = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

  it('each resume mode in the session runner is settled by resumeModeFor', () => {
    const text = src('src/providers/claude-code-session.ts');
    const lines = text.split('\n')
      .filter((l) => !/^\s*(\*|\/\/)/.test(l) && /resumemode\s*=[^=]/i.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(3);
    // The one-off reads of the record (resolveResumeArgs' recordMode) come from resumeModeFor too.
    for (const line of lines) expect(line).toMatch(/resumeModeFor|recordMode/);
    expect(text).toMatch(/resolvedMode, unnamed: modeUnnamed \} = await resumeModeFor\(record\)/);
    // Nothing else in src reads the record's mode for a resume without settling the placeholder.
    const callers = [...text.matchAll(/recordedModeToResume\(/g)].length;
    expect(callers).toBe(2); // its definition and resumeModeFor's own call
  });

  it('each write of a chosen mode writes the pick beside it', () => {
    // Every place a person or Walnut sets a record's mode (not one the CLI reports): a new one joins the list.
    const files = ['src/core/sessions/session-lifecycle.ts', 'src/web/routes/session-chat.ts', 'src/core/sessions/session-extras.ts', 'src/core/sessions/adopt-search-session.ts'];
    let writes = 0;
    for (const file of files) {
      const lines = src(file).split('\n');
      lines.forEach((line, i) => {
        if (!/modeChosen: true|mode: 'bypass'/.test(line) || !/updateSessionRecord\(/.test(line)) return;
        writes++;
        expect(lines.slice(Math.max(0, i - 2), i + 1).join('\n'), `${file}:${i + 1}`).toMatch(/pickedModeFields|\.\.\.picked\b/);
      });
    }
    expect(writes).toBe(5);
  });
});
