/**
 * The Undo of a pin move (web/src/undo/pin-restore.ts): one exact write per place the moved
 * tasks came from, then the pinned order with them back at their old places.
 *
 * A move takes the task's pinned subtasks along, each from its own tier (2026-12-07), so its
 * Undo cannot be the opposite move: that would bring every pinned subtask to the parent's old
 * tier, also one that sat in another tier before.
 */
import { describe, expect, it } from 'vitest';
import { pinRestoreOrder, pinRestoreWrites, type PinSnapshot } from '../../web/src/undo/pin-restore';

const always = () => true;

describe('pinRestoreWrites', () => {
  it('sends the task to its tier and each subtask to the tier it sat in, one write per tier', () => {
    const snap: PinSnapshot = {
      pinned: true, tier: 'focus', order: [],
      family: [{ id: 'kid', tier: 'focus' }, { id: 'placed', tier: 'satellite' }, { id: 'custom', tier: 'ct_later' }, { id: 'deep', tier: 'focus' }],
    };
    expect(pinRestoreWrites('leader', snap, always)).toEqual([
      { tier: 'focus', ids: ['leader', 'kid', 'deep'] },
      { tier: 'satellite', ids: ['placed'] },
      { tier: 'ct_later', ids: ['custom'] },
    ]);
  });

  it('takes a task that was off the board off again, and leaves its subtasks pinned in their tiers', () => {
    const snap: PinSnapshot = { pinned: false, family: [{ id: 'kid', tier: 'focus' }] };
    expect(pinRestoreWrites('leader', snap, always)).toEqual([
      { tier: null, ids: ['leader'] },
      { tier: 'focus', ids: ['kid'] },
    ]);
  });

  it('a snapshot kept by an older page (no family, no order) restores the task alone', () => {
    expect(pinRestoreWrites('leader', { pinned: false }, always)).toEqual([{ tier: null, ids: ['leader'] }]);
    expect(pinRestoreWrites('leader', { pinned: true, tier: 'focus', order: ['leader'] }, always)).toEqual([{ tier: 'focus', ids: ['leader'] }]);
    // A pinned snapshot with no tier reads as Satellite, the tier stored as none.
    expect(pinRestoreWrites('leader', { pinned: true }, always)).toEqual([{ tier: 'satellite', ids: ['leader'] }]);
  });

  it('leaves out a task that cannot go back (completed and off the board now)', () => {
    const snap: PinSnapshot = { pinned: true, tier: 'focus', order: [], family: [{ id: 'done', tier: 'focus' }, { id: 'kid', tier: 'satellite' }] };
    expect(pinRestoreWrites('leader', snap, (id) => id !== 'done')).toEqual([
      { tier: 'focus', ids: ['leader'] },
      { tier: 'satellite', ids: ['kid'] },
    ]);
    expect(pinRestoreWrites('leader', snap, () => false)).toEqual([]);
  });
});

describe('pinRestoreOrder', () => {
  const snap: PinSnapshot = {
    pinned: true, tier: 'focus',
    order: ['x', 'leader', 'kid', 'y', 'deep', 'z'],
    family: [{ id: 'kid', tier: 'focus' }, { id: 'deep', tier: 'focus' }],
  };

  it('puts the whole family back at its old places, not only the task', () => {
    // After the Undo's writes the three are pinned again, at the bottom.
    expect(pinRestoreOrder('leader', snap, ['x', 'y', 'z', 'leader', 'kid', 'deep'])).toEqual(['x', 'leader', 'kid', 'y', 'deep', 'z']);
  });

  it('keeps the pins as they are now: one added since stays, one removed since is not brought back', () => {
    expect(pinRestoreOrder('leader', snap, ['y', 'new', 'z', 'leader', 'kid', 'deep'])).toEqual(['y', 'leader', 'kid', 'new', 'deep', 'z']);
  });

  it('leaves out a moved task that is not pinned now (its write was refused)', () => {
    expect(pinRestoreOrder('leader', snap, ['x', 'y', 'z', 'leader', 'deep'])).toEqual(['x', 'leader', 'y', 'z', 'deep']);
  });

  it('is null with no order to go back to, or when none of them is pinned', () => {
    expect(pinRestoreOrder('leader', { pinned: false }, ['x', 'leader'])).toBeNull();
    expect(pinRestoreOrder('leader', snap, ['x', 'y', 'z'])).toBeNull();
  });
});
