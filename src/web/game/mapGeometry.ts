import { DOOR_DY, HQ, SLOTS } from '../../shared/layout';

type Point = { x: number; y: number };

export function didDrag(start: Point, current: Point): boolean {
  return Math.hypot(current.x - start.x, current.y - start.y) > 6;
}

/**
 * Clique de verdade no mapa: apertou e soltou sobre o próprio mapa, sem arrastar.
 * O Phaser também avisa quando o mouse é solto sobre um painel por cima do mapa
 * (por exemplo no X de fechar); sem isso, o clique reabriria o que está embaixo.
 */
export function isMapClick(
  pointer: { downElement: unknown; upElement: unknown },
  canvas: unknown,
  wasDragging: unknown,
  lastPanelClosedAt = Number.NEGATIVE_INFINITY,
  now = performance.now(),
): boolean {
  return wasDragging !== true && pointer.downElement === canvas && pointer.upElement === canvas
    && !closedPanelJustNow(lastPanelClosedAt, now);
}

/** Um painel acabou de fechar: o 2º clique no X não pode reabrir o prédio ou herói que estava atrás dele. */
export const PANEL_CLOSE_GRACE_MS = 250;
export function closedPanelJustNow(lastPanelClosedAt: number, now: number): boolean {
  return now - lastPanelClosedAt < PANEL_CLOSE_GRACE_MS;
}

export function zoomScrollDelta(cursorOffset: number, zoom: number, nextZoom: number): number {
  return cursorOffset * (1 / zoom - 1 / nextZoom);
}

export const ROADS: ReadonlyArray<readonly [Point, Point]> = [
  [{ x: HQ.x, y: HQ.y + DOOR_DY }, { x: HQ.x, y: 1195 }],
  ...[355, 775, 1195].map((y) => [{ x: 250, y }, { x: 1670, y }] as const),
  ...SLOTS.map(({ x, y }) => [{ x, y: y + DOOR_DY }, { x, y: y + 55 }] as const),
];
