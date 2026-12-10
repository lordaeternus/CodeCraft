import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { FACTION_COLORS } from './types';
import { RACES, raceKey, raceOf } from './races';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));
const manifest: { key: string; url: string; frames?: number; frameWidth?: number }[] = JSON.parse(
  readFileSync(join(publicDir, 'assets/races/manifest.json'), 'utf8'),
);
const byKey = new Map(manifest.map((entry) => [entry.key, entry]));

test('a mesma conversa cai sempre na mesma raça', () => {
  expect(raceOf('00000000-0000-4000-8000-000000000001')).toBe(raceOf('00000000-0000-4000-8000-000000000001'));
  expect(RACES).toContain(raceOf(''));
});

test('o sorteio espalha as conversas pelas 8 raças', () => {
  const counts = new Map<string, number>();
  for (let i = 0; i < 800; i++) {
    const race = raceOf(`thread:${i}:${(i * 2654435761 >>> 0).toString(16)}`);
    counts.set(race, (counts.get(race) ?? 0) + 1);
  }
  for (const race of RACES) expect(counts.get(race) ?? 0, race).toBeGreaterThan(50);
});

test('há uma tira de cada animação para cada raça e cor, e um rosto', () => {
  expect(manifest).toHaveLength(160);
  const frames = { idle: 12, walk: 9, work: 9, cast: 10 } as const;
  for (const race of RACES) for (const color of FACTION_COLORS) {
    for (const anim of ['idle', 'walk', 'work', 'cast'] as const) {
      const entry = byKey.get(raceKey(race, color, anim));
      expect(entry?.frames, raceKey(race, color, anim)).toBe(frames[anim]);
      expect(entry?.frameWidth).toBe(192);
      expect(statSync(join(publicDir, entry!.url), { throwIfNoEntry: false })?.isFile()).toBe(true);
    }
    expect(statSync(join(publicDir, `assets/races/face_${race}_${color}.png`), { throwIfNoEntry: false })?.isFile()).toBe(true);
  }
});
