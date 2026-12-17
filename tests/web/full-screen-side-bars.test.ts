/**
 * A full screen sheet covers the side bars by default; a rail click brings one out beside it,
 * another puts it back, and the next full screen starts covered again (2026-12-17, the user:
 * "default don't show anything, but if user click one more time for the side bar icon of that,
 * show it").
 */
import { afterEach, describe, expect, it } from 'vitest';
import { fullscreenArea } from '../../web/src/components/layout/fullscreen-area';
import { besidePanes, hideBeside, showBeside } from '../../web/src/components/layout/full-screen-side-bars';

const releases: Array<() => void> = [];
function fullScreen(): () => void {
  const release = fullscreenArea.retain();
  releases.push(release);
  return release;
}

afterEach(async () => { while (releases.length) releases.pop()!(); await Promise.resolve(); });

describe('side bars beside a full screen sheet', () => {
  it('shows none by default and ignores a bring-out while nothing is full screen', () => {
    expect([...besidePanes()]).toEqual([]);
    showBeside('scratchpad');
    expect([...besidePanes()]).toEqual([]);
    fullScreen();
    expect([...besidePanes()]).toEqual([]);
  });

  it('brings a side bar out and puts it back, one pane at a time', () => {
    fullScreen();
    showBeside('scratchpad');
    expect([...besidePanes()]).toEqual(['scratchpad']);
    showBeside('agenda');
    expect(new Set(besidePanes())).toEqual(new Set(['scratchpad', 'agenda']));
    hideBeside('scratchpad');
    expect([...besidePanes()]).toEqual(['agenda']);
    hideBeside('agenda');
    expect([...besidePanes()]).toEqual([]);
  });

  it('keeps the choice across a second sheet and forgets it when the last one leaves', async () => {
    const first = fullScreen();
    showBeside('agenda');
    const second = fullScreen();
    first();
    await Promise.resolve();
    expect([...besidePanes()]).toEqual(['agenda']);
    second();
    await Promise.resolve();
    expect([...besidePanes()]).toEqual([]);
    fullScreen();
    await Promise.resolve();
    expect([...besidePanes()]).toEqual([]);
  });

  it('keeps the choice when a sheet releases and retains again in one commit', async () => {
    const release = fullScreen();
    showBeside('scratchpad');
    release();
    fullScreen();
    await Promise.resolve();
    expect([...besidePanes()]).toEqual(['scratchpad']);
  });

  it('counts a sheet kept behind an away page as covering nothing', async () => {
    releases.push(fullscreenArea.retain(false));
    await Promise.resolve();
    expect(fullscreenArea.inUse()).toBe(true);
    expect(fullscreenArea.onScreen()).toBe(false);
    showBeside('agenda');
    expect([...besidePanes()]).toEqual([]);
  });
});
