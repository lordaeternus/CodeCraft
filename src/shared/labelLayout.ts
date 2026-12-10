export interface LabelBoxInput {
  id: string;
  anchorX: number;
  anchorY: number;
  width: number;
  height: number;
  priority: number;
}

export interface LabelBoxResult {
  id: string;
  x: number;
  y: number;
  shifted: boolean;
}

export interface RectObstacle { x: number; y: number; width: number; height: number }

const finite = (...values: number[]) => values.every(Number.isFinite);

/** Entradas com coordenadas, tamanho ou prioridade inválidos (NaN, Infinity) são ignoradas, nunca derrubam o mapa. */
export function resolveLabelCollisions(
  inputs: readonly LabelBoxInput[],
  obstacles: readonly RectObstacle[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
): LabelBoxResult[] {
  const occupied = obstacles.filter(({ x, y, width, height }) => finite(x, y, width, height));
  const valid = inputs.filter(({ anchorX, anchorY, width, height, priority }) => finite(anchorX, anchorY, width, height, priority));
  const ordered = valid.sort((a, b) => a.priority - b.priority || a.anchorY - b.anchorY
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ordered.map(({ id, anchorX, anchorY, width: w, height: h }) => {
    const candidates = [[0, 0], [0, -h - 6], [0, -2 * (h + 6)], [-w * 0.55, -h - 4],
      [w * 0.55, -h - 4], [-w * 0.65, 0], [w * 0.65, 0], [0, h + 28],
      [-w * 0.55, -2 * (h + 6)], [w * 0.55, -2 * (h + 6)]];
    let best: RectObstacle | undefined;
    let bestScore = Infinity;
    const score = (rect: RectObstacle) => occupied.reduce((sum, obstacle) => {
      const dx = Math.min(rect.x + w, obstacle.x + obstacle.width + 4) - Math.max(rect.x, obstacle.x - 4);
      const dy = Math.min(rect.y + h, obstacle.y + obstacle.height + 4) - Math.max(rect.y, obstacle.y - 4);
      return sum + Math.max(0, dx) * Math.max(0, dy);
    }, 0);
    for (const [dx, dy] of candidates) {
      const rect = { x: anchorX + dx - w / 2, y: anchorY + dy - h, width: w, height: h };
      if (rect.x < bounds.minX || rect.x + w > bounds.maxX || rect.y < bounds.minY || rect.y + h > bounds.maxY) continue;
      const overlap = score(rect);
      if (overlap < bestScore) { best = rect; bestScore = overlap; }
      if (overlap === 0) break;
    }
    // Se nenhuma posição prevista cabe, compare as mesmas posições limitadas ao mapa.
    if (!best) {
      for (const [dx, dy] of candidates) {
        const rect = {
          x: Math.max(bounds.minX, Math.min(bounds.maxX - w, anchorX + dx - w / 2)),
          y: Math.max(bounds.minY, Math.min(bounds.maxY - h, anchorY + dy - h)),
          width: w, height: h,
        };
        const overlap = score(rect);
        if (overlap < bestScore) { best = rect; bestScore = overlap; }
        if (overlap === 0) break;
      }
    }
    occupied.push(best!);
    const x = best!.x + w / 2;
    const y = best!.y + h;
    return { id, x, y, shifted: x !== anchorX || y !== anchorY };
  });
}
