import { describe, expect, it } from 'vitest';
import { SLOTS, WORLD, YARD_SPOTS } from './layout';
import { resolveLabelCollisions, type LabelBoxInput, type RectObstacle } from './labelLayout';

const bounds = { minX: 0, minY: 0, maxX: WORLD.width, maxY: WORLD.height };
const box = (id: string, anchorX: number, anchorY: number, priority = 2): LabelBoxInput =>
  ({ id, anchorX, anchorY, width: 140, height: 36, priority });

function expectSeparated(inputs: LabelBoxInput[], obstacles: RectObstacle[] = []) {
  const placed = [...obstacles];
  for (const { id, x, y } of resolveLabelCollisions(inputs, obstacles, bounds)) {
    const { width, height } = inputs.find((input) => input.id === id)!;
    const rect = { x: x - width / 2, y: y - height, width, height };
    for (const other of placed) {
      expect(rect.x >= other.x + other.width + 4 || rect.x + width + 4 <= other.x
        || rect.y >= other.y + other.height + 4 || rect.y + height + 4 <= other.y).toBe(true);
    }
    placed.push(rect);
  }
}

describe('resolveLabelCollisions', () => {
  it('separa dois heróis lado a lado', () => expectSeparated([box('a', 400, 400), box('b', 460, 400)]));

  it('separa dez placas no mesmo pátio sem cobrir a faixa do prédio', () => {
    const { x, y } = SLOTS[0];
    expectSeparated(YARD_SPOTS.slice(0, 10).map(({ dx, dy }, i) => box(String(i), x + dx, y + dy - 78)),
      [{ x: x - 74, y, width: 148, height: 48 }]);
  });

  it('preserva o deslocamento (0, 0) do selecionado quando possível', () => {
    expect(resolveLabelCollisions([box('a', 400, 400), box('z', 400, 400, 0)], [], bounds)).toEqual([
      { id: 'z', x: 400, y: 400, shifted: false }, { id: 'a', x: 400, y: 358, shifted: true },
    ]);
  });

  it('respeita os limites inclusive nos cantos sem candidato válido', () => {
    const inputs = [box('a', 0, 0), box('b', WORLD.width, WORLD.height)];
    for (const { x, y } of resolveLabelCollisions(inputs, [], bounds)) {
      expect(x - 70).toBeGreaterThanOrEqual(bounds.minX);
      expect(x + 70).toBeLessThanOrEqual(bounds.maxX);
      expect(y - 36).toBeGreaterThanOrEqual(bounds.minY);
      expect(y).toBeLessThanOrEqual(bounds.maxY);
    }
  });
});

describe('resolveLabelCollisions com valores inválidos', () => {
  it('ignora entradas com NaN ou Infinity sem lançar erro e mantém as demais', () => {
    const inputs = [
      box('ok', 400, 400), box('nan-x', Number.NaN, 400), box('nan-y', 400, Number.NaN),
      box('inf', Number.POSITIVE_INFINITY, 400), box('prioridade', 400, 400, Number.NaN),
      { ...box('largura', 400, 400), width: Number.NaN }, { ...box('altura', 400, 400), height: Number.NaN },
    ];
    expect(() => resolveLabelCollisions(inputs, [], bounds)).not.toThrow();
    expect(resolveLabelCollisions(inputs, [], bounds)).toEqual([{ id: 'ok', x: 400, y: 400, shifted: false }]);
  });

  it('ignora obstáculos com NaN em vez de estourar', () => {
    const obstacles = [{ x: Number.NaN, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: Number.NaN, height: 10 }];
    expect(resolveLabelCollisions([box('a', 400, 400)], obstacles, bounds)).toEqual([{ id: 'a', x: 400, y: 400, shifted: false }]);
  });

  it('lista vazia ou só com entradas inválidas devolve lista vazia', () => {
    expect(resolveLabelCollisions([], [], bounds)).toEqual([]);
    expect(resolveLabelCollisions([box('x', Number.NaN, Number.NaN)], [], bounds)).toEqual([]);
  });
});
