/**
 * Guard: no "nothing here" state of the home task panel stands over a task row it draws.
 *
 * 2026-11-29, the user, on the Focus tab with a Project chip: "No tasks match these filters" over a
 * "Needs you (1)" row of the task he had open (a row shown past the chips, spec 5.12): "why does it
 * say no tasks, and then there is one below?". Every state that can share the list with such a row
 * takes `beside` and turns into one line saying why the row is there.
 *
 * This test enumerates every empty, loading and unavailable state the panel's files draw. Each
 * one either takes `beside`, or is listed below with the reason no override row can be drawn with
 * it. A new state fails here until it is one or the other.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const FILES = [
  'web/src/components/tasks/TodoPanel.tsx',
  'web/src/components/tasks/StatusSections.tsx',
  'web/src/components/tasks/FocusSatelliteCards.tsx',
];

/** States that never share the list with a row shown past the chips, and why. */
const NEVER_BESIDE_A_ROW: Record<string, string> = {
  'todo-empty-board': 'the board has no task at all',
  'todo-load-error': 'the board could not be read',
  'todo-loading': 'the board is still loading',
  'todo-search-empty': 'a search draws its hits, never a row past the chips',
  'todo-search-pending': 'a search draws its hits, never a row past the chips',
  'todo-recent-empty': 'Recent with no task opened yet: a task opened is a recent one',
  'todo-recent-search-empty': 'a search on Recent',
  'todo-pinned-empty': 'nothing is pinned, and a pinned tab draws only pinned tasks',
};

/** The panel states that take `beside`, by component. */
const BESIDE_COMPONENTS = ['TodoFilterEmpty', 'TodoListEmpty'];

function states(src: string): { tag: string; text: string }[] {
  const out: { tag: string; text: string }[] = [];
  const re = /<(EmptyState|LoadingState|UnavailableState|PhoneTierEmpty|TodoFilterEmpty|TodoListEmpty)\b[^>]*?\/?>/gs;
  for (const m of src.matchAll(re)) out.push({ tag: m[1], text: m[0] });
  return out;
}

describe('home task panel: no empty state over a row it draws (2026-11-29)', () => {
  it('every state either says why a row past the chips is there, or cannot meet one', () => {
    const unclassified: string[] = [];
    for (const file of FILES) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      for (const s of states(src)) {
        if (BESIDE_COMPONENTS.includes(s.tag)) {
          if (!/\bbeside=\{/.test(s.text)) unclassified.push(`${file}: <${s.tag}> without beside`);
          continue;
        }
        // The phone's empty tier draws only when the tier has no card, the override's included.
        if (s.tag === 'PhoneTierEmpty') continue;
        const id = /testId="([^"]+)"/.exec(s.text)?.[1];
        if (!id || !(id in NEVER_BESIDE_A_ROW)) unclassified.push(`${file}: <${s.tag}${id ? ` testId="${id}"` : ''}>`);
      }
    }
    expect(unclassified, 'take `beside` (TodoListEmpty, TodoFilterEmpty) or list it in NEVER_BESIDE_A_ROW with why').toEqual([]);
  });

  it('the beside line names why the row is there and keeps the way out', () => {
    const src = readFileSync(join(ROOT, 'web/src/components/tasks/TodoFilterEmpty.tsx'), 'utf8');
    expect(src).toContain("opened: 'The task you opened stays in view.'");
    expect(src).toContain("created: 'The task you just created stays in view.'");
    // The beside form is one row-size line, never the centred state over the row.
    expect(src).toMatch(/size=\{beside \? 'row' : 'section'\}/);
  });
});
