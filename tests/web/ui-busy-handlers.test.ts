/**
 * A key of the browser extension that waits for its own answer is busy, never off: its words, its
 * accessible name and `aria-busy` say so, and only the key that started the work shows it
 * (packages/browser-extension/src/busy.ts). Every click and submit handler is enumerated from the
 * source, so a handler added tomorrow that waits without the helper fails here.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseHTML } from 'linkedom';
import { WRAPPERS, handlersOf, handlersWithoutBusy, wrappersCallTheHelper } from './ui-busy-handlers-scan';
import { setBusy, whileBusy } from '../../packages/browser-extension/src/busy';

const SRC = path.resolve(__dirname, '../../packages/browser-extension/src');
const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.ts'));
const read = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8');

describe('every click and submit handler of the extension that waits goes through the busy helper', () => {
  it('none waits without it (or a `no-busy:` reason)', () => {
    const bad = files.flatMap((f) => handlersWithoutBusy(read(f), f).map((n) => `${f}:${n}`));
    expect(bad, 'a handler that waits must use whileBusy/setBusy (busy.ts) or say `no-busy: <why>`').toEqual([]);
  });

  it('the enumeration sees the handlers (it is not matching nothing)', () => {
    const all = files.flatMap((f) => handlersOf(read(f), f).map((h) => ({ f, ...h })));
    expect(all.length).toBeGreaterThan(70);
    // The keys that wait for an answer today, each found and busy-aware.
    for (const f of ['popup.ts', 'key-pop.ts', 'grant.ts', 'savebar.ts', 'popup-item.ts', 'popup-disconnect.ts', 'content.ts']) {
      expect(all.filter((h) => h.f === f && h.busyAware).length, f).toBeGreaterThan(0);
    }
    // popup.ts alone: Connect, Connect with this code, Unlock.
    expect(all.filter((h) => h.f === 'popup.ts' && h.busyAware).length).toBeGreaterThanOrEqual(3);
  });

  it('every wrapper a handler may call really calls the helper', () => {
    for (const f of Object.keys(WRAPPERS)) expect(wrappersCallTheHelper(read(f), f), f).toBe(true);
    expect(fs.readFileSync(path.join(SRC, 'savebar.ts'), 'utf8')).toMatch(/async function act\([^)]*\)[^{]*\{\s*await whileBusy\(/);
    expect(read('popup-item.ts')).toMatch(/const fillFrom = [^\n]*whileBusy\(/);
  });

  it('the scan itself: what it flags and what it lets through', () => {
    const f = 'x.ts';
    expect(handlersWithoutBusy("b.onclick = async () => { await ask({ type: 'a' }) }", f)).toEqual([1]);
    expect(handlersWithoutBusy("h('button', { onclick: () => void ask({ type: 'a' }) }, 'Go')", f)).toEqual([1]);
    expect(handlersWithoutBusy("b.addEventListener('click', () => { void fillTab(it, ctx) })", f)).toEqual([1]);
    expect(handlersWithoutBusy("iconButton(icon('x'), 'Remove', async () => { await ask({ type: 'a' }) })", f)).toEqual([1]);
    expect(handlersWithoutBusy("b.onclick = () => void whileBusy(b, 'Going\\u2026', async () => { await ask({ type: 'a' }) })", f)).toEqual([]);
    expect(handlersWithoutBusy("b.onclick = /* no-busy: opens a tab and leaves */ () => void ask({ type: 'a' })", f)).toEqual([]);
    expect(handlersWithoutBusy("b.onclick = () => { open() }", f)).toEqual([]);
    // A named handler is read through its definition.
    expect(handlersWithoutBusy("const go = async () => { await ask({ type: 'a' }) }\nb.onclick = go", f)).toEqual([2]);
    expect(handlersWithoutBusy("const go = () => void whileBusy(b, 'x', async () => { await ask({ type: 'a' }) })\nb.onclick = go", f)).toEqual([]);
    // A wrapper of its own file counts as the helper; a bare ask in that file still does not.
    expect(handlersOf("b.onclick = () => void act(b, 'save')", 'savebar.ts').map((h) => [h.waits, h.busyAware])).toEqual([[true, true]]);
    expect(handlersOf("b.onclick = () => void act(b, 'save')", 'x.ts').map((h) => [h.waits, h.busyAware])).toEqual([[false, false]]);
    expect(handlersWithoutBusy("b.onclick = () => void ask({ type: 'a' })", 'savebar.ts')).toEqual([1]);
  });
});

describe('the busy helper, on a key in a document', () => {
  const doc = () => {
    const { document } = parseHTML('<html><body><button id="a" aria-label="Fill Docs"><b>Fill</b></button><button id="b">Other</button></body></html>');
    return { a: document.getElementById('a') as unknown as HTMLButtonElement, b: document.getElementById('b') as unknown as HTMLButtonElement };
  };
  const later = <T>(v: T, ms = 20) => new Promise<T>((r) => setTimeout(() => r(v), ms));

  it('a delayed success: busy words, name and aria-busy while it waits, then put back', async () => {
    const { a, b } = doc();
    const run = whileBusy(a, 'Filling…', () => later('ok'), 'Filling Docs…');
    expect(a.getAttribute('aria-busy')).toBe('true');
    expect(a.disabled).toBe(true);
    expect(a.textContent).toBe('Filling…');
    expect(a.getAttribute('aria-label')).toBe('Filling Docs…');
    // Only the key that started it is marked.
    expect(b.hasAttribute('aria-busy')).toBe(false);
    expect(b.disabled).toBe(false);
    expect(await run).toBe('ok');
    expect(a.hasAttribute('aria-busy')).toBe(false);
    expect(a.disabled).toBe(false);
    expect(a.textContent).toBe('Fill');
    expect(a.querySelector('b')).not.toBeNull();
    expect(a.getAttribute('aria-label')).toBe('Fill Docs');
  });

  it('a delayed failure: the key is put back and the failure still reaches the caller', async () => {
    const { a } = doc();
    const run = whileBusy(a, 'Filling…', () => later(0).then(() => { throw new Error('no'); }));
    expect(a.getAttribute('aria-busy')).toBe('true');
    await expect(run).rejects.toThrow('no');
    expect(a.hasAttribute('aria-busy')).toBe(false);
    expect(a.disabled).toBe(false);
    expect(a.textContent).toBe('Fill');
    expect(a.getAttribute('aria-label')).toBe('Fill Docs');
  });

  it('a second press while it waits starts nothing', async () => {
    const { a } = doc();
    let started = 0;
    const work = () => { started++; return later(1); };
    const first = whileBusy(a, 'Filling…', work);
    expect(await whileBusy(a, 'Filling…', work)).toBeUndefined();
    await first;
    expect(started).toBe(1);
  });

  it('a stage ("Checking...") changes the words and keeps the original to come back to', () => {
    const { b } = doc();
    setBusy(b, true, 'Unlocking…');
    setBusy(b, true, 'Checking…');
    expect(b.textContent).toBe('Checking…');
    setBusy(b, false);
    expect(b.textContent).toBe('Other');
    expect(b.hasAttribute('aria-label')).toBe(false);
  });
});
