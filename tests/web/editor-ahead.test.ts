/**
 * The editor kept ready for the next empty note (useEditorAhead): which note gets it, and that it is the same
 * mounted editor all the way, never one shared by two notes.
 *
 * Why (2026-12-30): the frame of a New note press made a whole editor. One is mounted while the page is idle
 * instead; taken by the wrong note, or twice, it would put one note's words into another.
 *
 * Real React over a DOM, with a stand-in for the editor that counts its mounts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, useEffect, useState } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { createPortal } from '../../web/node_modules/react-dom/index.js';

let mounts = 0;
let gone: number[] = [];
let idle: Array<() => void> = [];
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;
type Mod = typeof import('../../web/src/components/notes/useEditorAhead');
let useEditorAhead: Mod['useEditorAhead'];
let EditorSlotPlace: Mod['EditorSlotPlace'];

/** Says which mount it is and which note it was last given. */
function FakeEditor({ note }: { note: string }) {
  const [n] = useState(() => ++mounts);
  useEffect(() => () => { gone.push(n); }, [n]);
  return createElement('p', null, `${n}:${note}`);
}
let slots: ReturnType<typeof useEditorAhead>;
function Panel({ note, text, on = true }: { note: string; text: string; on?: boolean }) {
  slots = useEditorAhead(on, note, text === '');
  const { taken, spare } = slots;
  return createElement('div', null,
    taken ? createElement(EditorSlotPlace, { key: taken.id, el: taken.el }) : createElement(FakeEditor, { key: note, note }),
    [taken && createPortal(createElement(FakeEditor, { note }), taken.el, taken.id), spare && createPortal(createElement(FakeEditor, { note: 'none' }), spare.el, spare.id)]);
}
const show = (note: string, text: string, on?: boolean) => act(async () => { root!.render(createElement(Panel, { note, text, on })); });
const rest = () => act(async () => { for (const run of idle.splice(0)) run(); });
/** The editor of the open note, on the page. */
const shown = () => host.textContent;

beforeEach(async () => {
  const dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>');
  Object.assign(dom.window, {
    requestIdleCallback: (run: () => void) => { idle.push(run); return run; },
    cancelIdleCallback: (id: unknown) => { idle = idle.filter((run) => run !== id); },
  });
  vi.stubGlobal('window', dom.window); vi.stubGlobal('document', dom.document); vi.stubGlobal('HTMLElement', dom.HTMLElement); vi.stubGlobal('Node', dom.Node);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mounts = 0; gone = []; idle = [];
  ({ useEditorAhead, EditorSlotPlace } = await import('../../web/src/components/notes/useEditorAhead'));
  host = dom.document.getElementById('host') as unknown as HTMLElement;
  root = createRoot(host);
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; vi.unstubAllGlobals(); });

describe('the editor kept ready for the next empty note', () => {
  it('is mounted once the page is idle, outside the document', async () => {
    await show('a.md', 'words');
    expect(mounts).toBe(1);
    await rest();
    expect(mounts).toBe(2);
    expect(slots.spare!.el.textContent).toBe('2:none');
    expect(host.textContent).toBe('1:a.md');
  });

  it('is taken by the next note opened empty: no editor is made in that draw, and the note before keeps none', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    expect(mounts).toBe(2);
    expect(shown()).toBe('2:Untitled.md');
    expect(gone).toEqual([1]);
  });

  it('stays with its note once words are in it, and goes when the note is left', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    await rest();
    await show('Untitled.md', 'typed');
    expect(shown()).toBe('2:Untitled.md');
    await show('a.md', 'words');
    expect(gone).toEqual([1, 2]);
    expect(shown()).toBe('4:a.md');
  });

  it('two empty notes in a row never share one: each takes its own, or has one made', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    await show('Untitled 1.md', ''); // before the page was idle again
    expect(shown()).toBe('3:Untitled 1.md');
    await rest();
    await show('Untitled 2.md', '');
    expect(shown()).toBe('4:Untitled 2.md');
    expect(gone).toEqual([1, 2, 3]);
  });

  it('is put on the page once: a later draw never moves it, which would take the caret out of it', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    const place = slots.taken!.el.parentElement!;
    const put = vi.spyOn(place, 'append');
    await show('Untitled.md', 't');
    await show('Untitled.md', 'typed');
    expect(put).not.toHaveBeenCalled();
    expect(slots.taken!.el.parentElement).toBe(place);
  });

  it('a note with text never takes it', async () => {
    await show('a.md', 'words');
    await rest();
    await show('b.md', 'more words');
    expect(shown()).toBe('3:b.md');
    expect(slots.spare!.el.textContent).toBe('2:none');
  });

  it('is not kept where no note is made, and goes with the page', async () => {
    await show('a.md', 'words', false);
    await rest();
    expect(mounts).toBe(1);
    await show('a.md', 'words', true);
    await rest();
    expect(mounts).toBe(2);
    await act(async () => { root!.render(null); });
    expect(gone.sort()).toEqual([1, 2]);
    root!.unmount(); root = null;
  });
});
