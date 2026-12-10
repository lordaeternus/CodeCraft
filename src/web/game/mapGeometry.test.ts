import { describe, expect, it } from 'vitest';
import { DOOR_DY, HQ, SLOTS } from '../../shared/layout';
import { closedPanelJustNow, didDrag, isMapClick, PANEL_CLOSE_GRACE_MS, ROADS, zoomScrollDelta } from './mapGeometry';

describe('map geometry', () => {
  it('starts dragging only beyond six pixels in any direction', () => {
    const start = { x: 10, y: 10 };
    expect(didDrag(start, { x: 4, y: 10 })).toBe(false);
    expect(didDrag(start, { x: 5, y: 5 })).toBe(true);
  });

  it.each([[-400, 1, 2.5], [250, 2, 0.85], [0, 1, 1.5]])(
    'keeps the world point at cursor offset %s while zooming %s → %s', (offset, zoom, next) => {
      const scroll = 130;
      expect(scroll + zoomScrollDelta(offset, zoom, next) + offset / next).toBeCloseTo(scroll + offset / zoom);
    },
  );

  it('connects HQ and every door through the central avenue and corridors', () => {
    const [avenue, ...roads] = ROADS;
    expect(avenue).toEqual([{ x: HQ.x, y: HQ.y + DOOR_DY }, { x: HQ.x, y: 1195 }]);
    const corridors = roads.slice(0, 3);
    expect(corridors.map(([a]) => a.y)).toEqual([355, 775, 1195]);
    for (const { x, y } of SLOTS) {
      const spur = roads.find(([a]) => a.x === x && a.y === y + DOOR_DY);
      expect(spur).toBeDefined();
      const [, end] = spur!;
      expect(corridors.some(([left, right]) => left.y === end.y && end.x >= left.x && end.x <= right.x
        && HQ.x >= left.x && HQ.x <= right.x && end.y >= avenue[0].y && end.y <= avenue[1].y)).toBe(true);
    }
  });
});

describe('isMapClick', () => {
  const canvas = {};
  it('aceita clique apertado e solto no mapa, sem arrastar', () => {
    expect(isMapClick({ downElement: canvas, upElement: canvas }, canvas, false)).toBe(true);
  });
  it('ignora o mouse solto sobre um painel por cima do mapa', () => {
    expect(isMapClick({ downElement: canvas, upElement: {} }, canvas, false)).toBe(false);
  });
  it('ignora o fim de um arraste', () => {
    expect(isMapClick({ downElement: canvas, upElement: canvas }, canvas, true)).toBe(false);
  });
  it('ignora o aperto que começou fora do mapa (seleção de texto de um painel)', () => {
    expect(isMapClick({ downElement: {}, upElement: canvas }, canvas, false)).toBe(false);
  });
  it('ignora o clique logo depois de fechar um painel (2º clique no X)', () => {
    const pointer = { downElement: canvas, upElement: canvas };
    expect(isMapClick(pointer, canvas, false, 1000, 1000 + PANEL_CLOSE_GRACE_MS - 1)).toBe(false);
    expect(isMapClick(pointer, canvas, false, 1000, 1000 + PANEL_CLOSE_GRACE_MS)).toBe(true);
    expect(isMapClick(pointer, canvas, false)).toBe(true);
  });
  it('closedPanelJustNow vale 250 ms', () => {
    expect(PANEL_CLOSE_GRACE_MS).toBe(250);
    expect(closedPanelJustNow(Number.NEGATIVE_INFINITY, 0)).toBe(false);
    expect(closedPanelJustNow(100, 349)).toBe(true);
    expect(closedPanelJustNow(100, 350)).toBe(false);
  });
});
