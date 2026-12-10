import { expect, test } from 'vitest';
import { LAND, levelForMissions, SLOTS, SLOT_COLORS, WORLD, YARD_SPOTS } from './layout';

test.each([
  [0, 1], [2, 1], [3, 2], [7, 2], [8, 3], [15, 4],
  [30, 5], [60, 6], [100, 7], [199, 7], [200, 8], [5000, 8],
])('%i missões correspondem ao nível %i', (missions, level) => {
  expect(levelForMissions(missions)).toBe(level);
});

test('há 13 vagas e 13 cores de vaga', () => {
  expect(SLOTS).toHaveLength(13);
  expect(SLOT_COLORS).toHaveLength(13);
});

test('as 12 posições do pátio cabem na ilha em todos os prédios', () => {
  expect(YARD_SPOTS).toHaveLength(12);
  for (const { x, y } of SLOTS) {
    for (const { dx, dy } of YARD_SPOTS) {
      expect(x + dx).toBeGreaterThanOrEqual(LAND.c0 * WORLD.tile);
      expect(x + dx).toBeLessThan((LAND.c1 + 1) * WORLD.tile);
      expect(y + dy).toBeGreaterThanOrEqual(LAND.r0 * WORLD.tile);
      expect(y + dy).toBeLessThan((LAND.r1 + 1) * WORLD.tile);
    }
  }
});
