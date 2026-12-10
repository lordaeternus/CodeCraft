import { expect, it } from 'vitest';
import { swapSlot } from './swapSlot';

it('swaps two visible projects without modifying the old slots or other projects', () => {
  const slots = { a: 1, b: 5, c: 12 };
  expect(swapSlot(slots, ['a', 'b'], 'a', 5)).toEqual({ a: 5, b: 1, c: 12 });
  expect(slots).toEqual({ a: 1, b: 5, c: 12 });
});

it('moves a displaced project to Auto when the incoming project has no slot', () => {
  expect(swapSlot({ b: 0, hidden: 0 }, ['a', 'b'], 'a', 0)).toEqual({ a: 0, hidden: 0 });
});

it('ignores hidden occupants, moves to a free slot and clears a slot for Auto', () => {
  const slots = { a: 1, hidden: 12 };
  const moved = swapSlot(slots, ['a'], 'a', 12);
  expect(moved).toEqual({ a: 12, hidden: 12 });
  expect(swapSlot(moved, ['a'], 'a', null)).toEqual({ hidden: 12 });
});
