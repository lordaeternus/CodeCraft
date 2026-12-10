import type { FactionColor } from './types';

export const WORLD = { width: 1920, height: 1408, tile: 64, cols: 30, rows: 22 };
// Retângulo de terra, em tiles (inclusive). O resto é água.
export const LAND = { c0: 1, r0: 1, c1: 28, r1: 20 };
// Índices no tileset "tiles" (9 colunas): índice = linha * 9 + coluna
export const TILE = { TL: 0, T: 1, TR: 2, L: 9, C: 10, R: 11, BL: 18, B: 19, BR: 20 };

// x,y = ponto da BASE do prédio (centro, embaixo).
export const HQ = { x: 960, y: 330 };
export const SLOTS: readonly { x: number; y: number }[] = [
  { x: 250, y: 300 }, { x: 590, y: 300 }, { x: 1330, y: 300 }, { x: 1670, y: 300 },
  { x: 250, y: 720 }, { x: 590, y: 720 }, { x: 1330, y: 720 }, { x: 1670, y: 720 },
  { x: 250, y: 1140 }, { x: 590, y: 1140 }, { x: 960, y: 1140 }, { x: 1330, y: 1140 }, { x: 1670, y: 1140 },
];
export function isMapSlot(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < SLOTS.length;
}
export const SLOT_COLORS: readonly FactionColor[] = [
  'Red', 'Purple', 'Yellow', 'Black',
  'Purple', 'Yellow', 'Black', 'Red',
  'Yellow', 'Black', 'Red', 'Purple', 'Yellow',
];
// Lugares dos heróis no pátio, relativos à base do prédio. O lugar 0 é do líder.
export const YARD_SPOTS: readonly { dx: number; dy: number }[] = [
  { dx: 0, dy: 122 }, { dx: -102, dy: 118 }, { dx: 102, dy: 118 }, { dx: -52, dy: 158 },
  { dx: 52, dy: 158 }, { dx: -146, dy: 154 }, { dx: 146, dy: 154 }, { dx: 0, dy: 196 },
  { dx: -96, dy: 196 }, { dx: 96, dy: 196 }, { dx: -152, dy: 202 }, { dx: 152, dy: 202 },
];
export const MAX_HEROES_PER_PROJECT = YARD_SPOTS.length;
export const DOOR_DY = 20; // porta do prédio = base + 20 (onde o herói nasce e some)

// Nível do prédio pelo total de missões do projeto.
export const LEVEL_THRESHOLDS = [0, 3, 8, 15, 30, 60, 100, 200];
export const LEVEL_BUILDINGS = ['house1', 'house2', 'house3', 'tower', 'barracks', 'archery', 'monastery', 'castle'] as const;
export function levelForMissions(missions: number): number {
  let level = 1;
  for (let i = 0; i < LEVEL_THRESHOLDS.length; i++) if (missions >= LEVEL_THRESHOLDS[i]) level = i + 1;
  return level;
}

// Linha de cada cor na imagem "ribbons" (cada linha tem 128 px de altura).
export const RIBBON_ROW: Record<FactionColor, number> = { Blue: 0, Red: 1, Yellow: 2, Purple: 3, Black: 4 };
