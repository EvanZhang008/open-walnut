/**
 * The editor kept ready for the next empty note (useEditorAhead), as the notes panel wires it: which note gets
 * it, and that it is the same mounted editor all the way, never one shared by two notes.
 *
 * Why (2026-12-30): the frame of a New note press made a whole editor. One is mounted while the page is idle
 * instead; taken by the wrong note, or twice, it would put one note's words into another. Made while the
 * person types, or in the frame of a press, it would hold that frame back.
 *
 * The real MarkdownEditorPanel over a DOM, with a stand-in for the editor that counts its mounts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';

const editors = vi.hoisted(() => ({ mounts: 0, gone: [] as number[], el: new Map<number, HTMLElement>() }));
vi.mock('@/hooks/usePhoneLayout', () => ({ isPhoneLayout: () => false, usePhoneLayout: () => false }));
vi.mock('@/stores/notes-corpus-store', () => ({ notesListCorpus: { recheck: () => {} }, renewListAfterScan: () => {}, useNotesListCorpus: () => [], useNoteTagsCorpus: () => [] }));
vi.mock('../../web/src/components/notes/NotesFormatToolbar', () => ({ NotesFormatToolbar: () => null }));
vi.mock('../../web/src/components/notes/BacklinksPanel', () => ({ BacklinksPanel: () => null }));
vi.mock('../../web/src/components/notes/RawMarkdownView', () => ({ RawMarkdownView: () => null }));
/** Says which mount it is and the text it was last given; nothing yet for one kept ready. */
vi.mock('../../web/src/components/notes/NotesEditor', async () => {
  const react = await import('../../web/node_modules/react/index.js');
  return {
    NOTES_PLACEHOLDER: '',
    NotesEditor: ({ content, ahead }: { content: string; ahead?: boolean }) => {
      const [n] = react.useState(() => ++editors.mounts);
      react.useEffect(() => () => { editors.gone.push(n); }, [n]);
      return react.createElement('p', { ref: (el: HTMLElement | null) => { if (el) editors.el.set(n, el); } }, `${n}:${ahead ? 'none' : content}`);
    },
  };
});

let idle: Array<() => void> = [];
let clock = 0;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;
type Panel = typeof import('../../web/src/components/notes/MarkdownEditorPanel');
let MarkdownEditorPanel: Panel['MarkdownEditorPanel'];

const show = (note: string, text: string, on = true) => act(async () => {
  root!.render(createElement(MarkdownEditorPanel, { docKey: note, remountKey: note, content: text, updatedAt: null, saveStatus: 'idle', onEditorUpdate: () => {}, emptyEditorAhead: true, readOnly: !on } as never));
});
/** The browser says it is idle. */
const rest = () => act(async () => { for (const run of idle.splice(0)) run(); });
const press = (type = 'keydown') => { document.dispatchEvent(new window.Event(type, { bubbles: true })); };
/** The editor of the open note, on the page. */
const shown = () => host.querySelector('.notes-rendered-wrap')!.textContent;
const ready = () => host.querySelector('[data-editor-ahead="ready"]') !== null;

beforeEach(async () => {
  const dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>');
  Object.assign(dom.window, {
    requestIdleCallback: (run: () => void) => { idle.push(run); return run; },
    cancelIdleCallback: (id: unknown) => { idle = idle.filter((run) => run !== id); },
  });
  vi.stubGlobal('window', dom.window); vi.stubGlobal('document', dom.document); vi.stubGlobal('HTMLElement', dom.HTMLElement); vi.stubGlobal('Node', dom.Node);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.advanceTimersByTime(clock += 10_000); // each test starts its clock again, and the keys of the one before are long past
  editors.mounts = 0; editors.gone = []; editors.el.clear(); idle = [];
  ({ MarkdownEditorPanel } = await import('../../web/src/components/notes/MarkdownEditorPanel'));
  host = dom.document.getElementById('host') as unknown as HTMLElement;
  root = createRoot(host);
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the editor kept ready for the next empty note', () => {
  it('is mounted once the page is idle, outside the document', async () => {
    await show('a.md', 'words');
    expect(editors.mounts).toBe(1);
    await rest();
    expect(editors.mounts).toBe(2);
    expect(ready()).toBe(true);
    expect(editors.el.get(2)!.textContent).toBe('2:none');
    expect(shown()).toBe('1:words');
  });

  it('is taken by the next note opened empty: no editor is made in that draw, and the note before keeps none', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    expect(editors.mounts).toBe(2);
    expect(shown()).toBe('2:');
    expect(editors.gone).toEqual([1]);
  });

  it('stays with its note once words are in it, and goes when the note is left', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    await rest();
    await show('Untitled.md', 'typed');
    expect(shown()).toBe('2:typed');
    await show('a.md', 'words');
    expect(editors.gone).toEqual([1, 2]);
    expect(shown()).toBe('4:words');
  });

  it('two empty notes in a row never share one: each takes its own, or has one made', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    await show('Untitled 1.md', ''); // before the page was idle again
    expect(shown()).toBe('3:');
    await rest();
    await show('Untitled 2.md', '');
    expect(shown()).toBe('4:');
    expect(editors.gone).toEqual([1, 2, 3]);
  });

  it('is put on the page once: a later draw never moves it, which would take the caret out of it', async () => {
    await show('a.md', 'words');
    await rest();
    await show('Untitled.md', '');
    const el = editors.el.get(2)!.parentElement!, place = el.parentElement!;
    expect(place.getAttribute('data-editor-ahead')).toBe('taken');
    const put = vi.spyOn(place, 'append');
    await show('Untitled.md', 't');
    await show('Untitled.md', 'typed');
    expect(put).not.toHaveBeenCalled();
    expect(el.parentElement).toBe(place);
  });

  it('a note with text never takes it', async () => {
    await show('a.md', 'words');
    await rest();
    await show('b.md', 'more words');
    expect(shown()).toBe('3:more words');
    expect(editors.el.get(2)!.textContent).toBe('2:none');
  });

  it('is never made within a second of a key, however idle the browser says it is', async () => {
    await show('a.md', 'words');
    for (const type of ['keydown', 'beforeinput']) {
      press(type);
      await rest();
      await act(async () => { vi.advanceTimersByTime(900); });
      await rest();
      expect(editors.mounts).toBe(1);
    }
    await act(async () => { vi.advanceTimersByTime(100); });
    press(); // between the wait and the browser's word
    await rest();
    expect(editors.mounts).toBe(1);
    await act(async () => { vi.advanceTimersByTime(1_000); });
    await rest();
    expect(editors.mounts).toBe(2);
  });

  it('where the browser does not say when it is idle, waits for a second with no key too', async () => {
    Object.assign(window, { requestIdleCallback: undefined });
    await show('a.md', 'words');
    await act(async () => { vi.advanceTimersByTime(600); });
    press();
    await act(async () => { vi.advanceTimersByTime(900); });
    expect(editors.mounts).toBe(1);
    await act(async () => { vi.advanceTimersByTime(101); });
    expect(editors.mounts).toBe(2);
  });

  it('turned off and on again (Done, then Edit on a phone), is not made in the draw of that press', async () => {
    await show('a.md', 'words');
    await rest();
    await show('a.md', 'words', false);
    expect(editors.gone).toEqual([2]);
    await show('a.md', 'words', true);
    expect(editors.mounts).toBe(2);
    await rest();
    expect(editors.mounts).toBe(3);
  });

  it('is not kept where no note is made, and goes with the page', async () => {
    await show('a.md', 'words', false);
    await rest();
    expect(editors.mounts).toBe(1);
    await show('a.md', 'words', true);
    await rest();
    expect(editors.mounts).toBe(2);
    await act(async () => { root!.render(null); });
    expect(editors.gone.sort()).toEqual([1, 2]);
    root!.unmount(); root = null;
  });
});
