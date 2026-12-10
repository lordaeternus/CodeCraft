import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { LEVEL_BUILDINGS } from './layout';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));
const manifest: { key: string; url: string; frames?: number }[] = JSON.parse(
  readFileSync(join(publicDir, 'assets/ts/manifest.json'), 'utf8'),
);
const byKey = new Map(manifest.map((entry) => [entry.key, entry]));

test('o manifest tem 175 chaves únicas e cada URL aponta para um arquivo', () => {
  expect(manifest).toHaveLength(175);
  expect(byKey.size).toBe(175);
  for (const { url } of manifest) {
    expect(statSync(join(publicDir, url), { throwIfNoEntry: false })?.isFile(), url).toBe(true);
  }
});

test.each([
  'shadow', 'tiles_path', 'sheep_grass',
  'avatar_lider', 'avatar_implementador', 'avatar_revisor', 'avatar_batedor',
])('o manifest inclui %s', (key) => {
  expect(byKey.has(key)).toBe(true);
});

const suffixes = [
  'pawn_idle', 'pawn_run', 'pawn_hammer', 'pawn_pickaxe', 'pawn_axe', 'pawn_knife', 'pawn_run_gold',
  'monk_idle', 'monk_run', 'monk_heal', 'monk_heal_fx',
  'warrior_idle', 'warrior_run', 'warrior_guard', 'warrior_attack1', 'warrior_attack2',
  'archer_idle', 'archer_run', 'archer_shoot',
  ...LEVEL_BUILDINGS.map((name) => `building_${name}`),
];

test.each(['Blue', 'Red', 'Purple', 'Yellow', 'Black'])('%s tem todas as animações e prédios exigidos', (color) => {
  for (const suffix of suffixes) {
    const key = `${color}_${suffix}`;
    expect(byKey.has(key), key).toBe(true);
  }
});

test.each([
  ['Red_pawn_hammer', 3],
  ['Red_monk_heal', 11],
  ['Blue_lancer_idle', 12],
  ['foam', 16],
  ['tiles', 54],
])('%s tem %i quadros', (key, frames) => {
  expect(byKey.get(key)?.frames).toBe(frames);
});
