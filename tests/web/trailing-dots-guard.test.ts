/**
 * Words that say something is going on end in one mark, the same on every screen of an area.
 *
 * 2026-12-20, the UI audit: the same word ended in three periods at some places and in the ellipsis
 * character at others ("Checking" 36 and 25, "Saving" 20 and 30, "Starting" 23 and 22), and one
 * screen held both: a session's header badge read "Loading..." over a history that read "Loading…",
 * a note's "Saving..." stood beside a task's "Saving…". The two marks are not the same width or
 * height in any font, so the pair reads as two hands.
 *
 * The line between the two, decided that day:
 * - The Settings panes and the Apps page's plugin cards write three periods. Their rule of the
 *   Settings rework (2026-09-23) is that a pane holds no symbol, and it counts the ellipsis
 *   character with the dashes, arrows and ticks (tests/web/remote-hosts-glyph-ratchet.test.ts,
 *   tests/web/settings-filter.test.ts, the C8 walk of tests/e2e/browser/settings-panes-addons.spec.ts).
 *   That rule stays as it is.
 * - Every other screen writes the ellipsis character, as about 600 of its lines already did.
 *
 * So outside those areas no word ends in three periods, but in the files listed below with the
 * reason each keeps them. Inside them no word ends in the ellipsis character, but in the files
 * listed below with how many each holds and why.
 *
 * What this reads: every .ts and .tsx file of web/src that is not a test, comments removed, escapes
 * decoded; a mark right after a letter, a digit, a closing bracket or brace (a value in a template or
 * in JSX: `{name}...`) or a percent sign. What it does not see: three periods that stand alone or
 * are joined on at run time (`name + '...'`) or follow a quote, a mark a stylesheet draws, and the
 * words the server sends (src/), which still write three periods (a session's "Reconnecting to
 * remote host..." activity line).
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { walk } from './css-scan';
import { WEB_SRC } from './ui-standard-scan';
import { decodeEscapes, stripComments } from './source-text-scan';

/** The areas that write three periods: the Settings panes and the Apps page, each with its page file. */
const PERIODS_AREA = /^(?:components\/settings\/|components\/apps-page\/|pages\/(?:SettingsPage|AppsPage)\.tsx$)/;

const AFTER_WORD = '(?<=[A-Za-z0-9)\\]%}])';
const PERIODS = new RegExp(`${AFTER_WORD}\\.\\.\\.(?!\\.)`, 'g');
const ELLIPSIS = new RegExp(`${AFTER_WORD}(?:\\u2026|&hellip;)`, 'g');

/** The lines of a source text where a word ends in the mark. */
function endsIn(src: string, mark: RegExp): number[] {
  const code = decodeEscapes(stripComments(src));
  return [...code.matchAll(mark)].map((m) => code.slice(0, m.index).split('\n').length);
}

/**
 * Files outside the three-period areas that keep three periods, each with why. Only these, and
 * only fewer: a file that moves to the ellipsis character leaves the list.
 */
const KEEPS_PERIODS: Record<string, string> = {
  'components/common/HostProblemRows.tsx': 'the keys of one host problem ("Retrying...", "Checking...", "Connecting..."): Settings > Hosts draws the same problem with the same words in its own rows, so the bar over a session and the pane read alike',
  'components/common/HostFixButton.tsx': 'a key of the host problem rows ("Starting..." beside Fix with agent), drawn in the same row as their keys',
  'components/sessions/path-selector/HostNote.tsx': 'the host problem keys of the folder picker: the same Retry, Check again and Connect as the host problem rows',
  'components/sessions/SessionHostErrorBar.tsx': 'the host problem keys of a session\'s error bar: the same Retry, Reconnect and Check again as the host problem rows',
  'components/sessions/HostGateErrorBar.tsx': 'the host problem keys of a new session\'s error bar: the same Retry and Check again as the host problem rows',
  'components/repositories/RepoForm.tsx': 'drawn only by the Repositories section of Settings',
};

/**
 * Files inside the three-period areas that keep an ellipsis character: how many, and why. Only
 * these, and only fewer.
 */
const KEEPS_ELLIPSIS: Record<string, { count: number; why: string }> = {
  'components/settings/sections/mail-rules-model.ts': {
    count: 3,
    why: 'two are the names of Mail\'s own menu items, quoted as Mail writes them ("Important…", "Not important…"); one is the cut mark of a pattern shown as code, where three periods would read as part of the regular expression',
  },
  'components/settings/plugin-update-view.ts': {
    count: 1,
    why: 'the cut mark of capReason counts as one character of the 120 it may hold; plainText turns it into three periods where the reason is drawn',
  },
};

describe('trailing dots: one mark per area', () => {
  const files = walk(WEB_SRC, ['.ts', '.tsx'])
    .filter((f) => !f.endsWith('.d.ts') && !/\.test\.tsx?$/.test(f) && !f.includes(`${path.sep}__tests__${path.sep}`))
    .sort()
    .map((f) => ({ file: path.relative(WEB_SRC, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
  const outside = files.filter((f) => !PERIODS_AREA.test(f.file));
  const inside = files.filter((f) => PERIODS_AREA.test(f.file));

  it('reads both sides of the app', () => {
    expect(outside.length).toBeGreaterThan(500);
    expect(inside.length).toBeGreaterThan(100);
    expect(outside.reduce((n, f) => n + endsIn(f.src, ELLIPSIS).length, 0)).toBeGreaterThan(400);
    expect(inside.reduce((n, f) => n + endsIn(f.src, PERIODS).length, 0)).toBeGreaterThan(150);
  });

  it('outside Settings and the Apps page no word ends in three periods', () => {
    const off = outside
      .filter((f) => !(f.file in KEEPS_PERIODS))
      .flatMap((f) => endsIn(f.src, PERIODS).map((line) => `${f.file}:${line}`));
    expect(off, 'write the ellipsis character (…) here: three periods are the mark of the Settings panes and the Apps page').toEqual([]);
  });

  it('the files that keep three periods only get fewer, and each still does', () => {
    const byFile = new Map(outside.map((f) => [f.file, f.src]));
    for (const [file, why] of Object.entries(KEEPS_PERIODS)) {
      expect(byFile.has(file), `${file}: gone, take it out of the list`).toBe(true);
      expect(endsIn(byFile.get(file) ?? '', PERIODS).length, `${file}: holds no three periods any more, take it out of the list`).toBeGreaterThan(0);
      expect(why.length).toBeGreaterThan(20);
    }
    expect(Object.keys(KEEPS_PERIODS).length).toBeLessThanOrEqual(6);
  });

  it('inside Settings and the Apps page no word ends in the ellipsis character', () => {
    const off = inside
      .filter((f) => !(f.file in KEEPS_ELLIPSIS))
      .flatMap((f) => endsIn(f.src, ELLIPSIS).map((line) => `${f.file}:${line}`));
    expect(off, 'write three periods here: a Settings pane holds no symbol, and its rule counts the ellipsis character as one').toEqual([]);
  });

  it('the files that keep an ellipsis character hold no more of them, and each still does', () => {
    const byFile = new Map(inside.map((f) => [f.file, f.src]));
    for (const [file, { count, why }] of Object.entries(KEEPS_ELLIPSIS)) {
      expect(byFile.has(file), `${file}: gone, take it out of the list`).toBe(true);
      const held = endsIn(byFile.get(file) ?? '', ELLIPSIS).length;
      expect(held, `${file}: holds ${held}, the list says ${count}: a new one writes three periods, a removed one lowers the count`).toBe(count);
      expect(why.length).toBeGreaterThan(20);
    }
    expect(Object.keys(KEEPS_ELLIPSIS).length).toBeLessThanOrEqual(2);
  });

  it('finds each way a word ends in a mark, and nothing else', () => {
    const src = [
      "const a = busy ? 'Saving...' : 'Save';",
      '<span className="x">Waiting for response...</span>',
      'const b = `Message ${name} (queued)...`;',
      "const c = `${done}%...`; const c2 = `Checking ${host}...`; const c3 = <i>{tool.name}...</i>;",
      '// a comment: Loading...',
      '{/* Loading... */}',
      "const d = [...list, ...more]; fn(...args); const e = name + '...';",
      "const f = 'one....';",
      "const g = 'Checking\\u2026'; const h = 'Loading…'; const i = <b>Wait&hellip;</b>;",
      "const j = '…'; const k = ' …';",
    ].join('\n');
    expect(endsIn(src, PERIODS)).toEqual([1, 2, 3, 4, 4, 4]);
    expect(endsIn(src, ELLIPSIS)).toEqual([9, 9, 9]);
  });
});
