import type { FactionColor } from './types';

export const RACES = ['human', 'undead', 'gnome', 'minotaur', 'dwarf', 'elf', 'orc', 'troll'] as const;
export type Race = typeof RACES[number];
export type RaceAnim = 'idle' | 'walk' | 'work' | 'cast';

export const RACE_LABEL: Record<Race, string> = {
  human: 'Humano', undead: 'Morto-vivo', gnome: 'Gnomo', minotaur: 'Minotauro',
  dwarf: 'Anão', elf: 'Elfo noturno', orc: 'Orc', troll: 'Troll',
};

/** Escala do sprite e altura do personagem (px acima dos pés, com escala 1). */
export const RACE_SHAPE: Record<Race, { sx: number; sy: number; height: number }> = {
  human: { sx: 1, sy: 1, height: 98 },
  undead: { sx: 1, sy: 1, height: 94 },
  gnome: { sx: 0.78, sy: 0.78, height: 112 },
  minotaur: { sx: 1.1, sy: 1.1, height: 108 },
  dwarf: { sx: 1.04, sy: 0.84, height: 98 },
  elf: { sx: 0.98, sy: 1.04, height: 96 },
  orc: { sx: 1.06, sy: 1.02, height: 90 },
  troll: { sx: 1.02, sy: 1.08, height: 98 },
};

/** Sorteio fixo: o mesmo id cai sempre na mesma raça (FNV-1a de 32 bits). */
export function raceOf(id: string): Race {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 15;
  return RACES[(hash >>> 0) % RACES.length];
}

export const raceKey = (race: Race, color: FactionColor, anim: RaceAnim) => `race_${race}_${color}_${anim}`;
export const faceUrl = (race: Race, color: FactionColor) => `/assets/races/face_${race}_${color}.png`;
