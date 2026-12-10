import { LAND, WORLD } from '../../shared/layout';

type Point = { x: number; y: number };
type Offsets = Record<string, Point>;

const KEY = 'guarnicao.heroPositions';
const MAX_ENTRIES = 200;

/** Limita a posição do herói à parte de terra do mapa, com folga para o sprite. */
export function clampToLand({ x, y }: Point): Point {
  const { tile } = WORLD;
  return {
    x: Math.min(Math.max(x, LAND.c0 * tile + 32), (LAND.c1 + 1) * tile - 32),
    y: Math.min(Math.max(y, LAND.r0 * tile + 56), (LAND.r1 + 1) * tile - 34),
  };
}

function read(): Offsets {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed as Offsets : {};
  } catch { return {}; }
}

/** Posição salva do herói, guardada em relação à porta do prédio (vale mesmo se o prédio mudar de vaga). */
export function savedPost(id: string, door: Point): Point | undefined {
  const offset = read()[id];
  if (!offset || !Number.isFinite(offset.x) || !Number.isFinite(offset.y)) return undefined;
  return clampToLand({ x: door.x + offset.x, y: door.y + offset.y });
}

export function savePost(id: string, door: Point, post: Point): void {
  const all = read();
  delete all[id];
  all[id] = { x: Math.round(post.x - door.x), y: Math.round(post.y - door.y) };
  // Guarda só as mais recentes para o registro não crescer para sempre.
  const ids = Object.keys(all);
  for (const old of ids.slice(0, Math.max(0, ids.length - MAX_ENTRIES))) delete all[old];
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* sem armazenamento: vale só nesta sessão */ }
}
