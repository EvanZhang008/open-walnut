/**
 * The model picker's engine rail widens out of the picker, so the engines' names never lie over the
 * models' (rail-names-left.ts). In a page: tests/e2e/browser/engine-rail-expand.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { railNamesLeft } from '../../web/src/components/sessions/rail-names-left';

const picker = { left: 300, top: 100, bottom: 500 };

describe('where the engine rail shows its names', () => {
  it('goes to the left when the window has the room, as tall as the picker shows it', () => {
    expect(railNamesLeft({ left: 300, top: 100, bottom: 500 }, picker, 127)).toEqual({ clipTop: 0, height: 400 });
  });

  it('stays over the models when the names would leave the window', () => {
    expect(railNamesLeft({ left: 134, top: 100, bottom: 500 }, picker, 127)).toBeNull();
    expect(railNamesLeft({ left: 135, top: 100, bottom: 500 }, picker, 127)).not.toBeNull();
  });

  it('a picker scrolled inside shows only the part of the rail that is in it', () => {
    expect(railNamesLeft({ left: 300, top: 40, bottom: 640 }, picker, 127)).toEqual({ clipTop: 60, height: 400 });
    expect(railNamesLeft({ left: 300, top: -500, bottom: 90 }, picker, 127)).toBeNull();
  });
});
