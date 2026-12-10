import type Phaser from 'phaser';
import type { ManifestEntry } from './boot';

const heroPropKeys = ['hero_prop_order', 'hero_prop_bench', 'hero_prop_lens', 'hero_prop_compass'];
const heroPropUrl = /^assets\/hero-props\/(?:[\w-]+\/)*[\w.-]+\.png$/;

function warnHeroProps(reason: string, detail?: unknown): ManifestEntry[] {
  if (detail !== undefined) console.warn(`[hero-props] catálogo ignorado (${reason})`, detail);
  else console.warn(`[hero-props] catálogo ignorado (${reason})`);
  return [];
}

export async function loadHeroPropsManifest(): Promise<ManifestEntry[]> {
  try {
    const response = await fetch('assets/hero-props/manifest.json');
    if (!response.ok) return warnHeroProps(`HTTP ${response.status}`);
    const entries: unknown = await response.json();
    if (!Array.isArray(entries) || entries.length !== heroPropKeys.length) return warnHeroProps('formato de lista inválido');

    const keys = new Set(heroPropKeys);
    const urls = new Set<string>();
    for (const entry of entries as Partial<ManifestEntry>[]) {
      if (!entry || typeof entry !== 'object') return warnHeroProps('entrada inválida');
      const { key, url, type, frames, width, height, frameWidth, frameHeight } = entry;
      if (typeof key !== 'string' || !keys.delete(key)) return warnHeroProps(`chave inválida ou duplicada: ${String(key)}`);
      if (type !== 'sheet' || frames !== 3 || width !== 192 || height !== 64 || frameWidth !== 64 || frameHeight !== 64) {
        return warnHeroProps(`metadados inválidos em ${key}`);
      }
      if (typeof url !== 'string' || !heroPropUrl.test(url) || url.includes('..') || urls.has(url)) {
        return warnHeroProps(`URL inválida ou duplicada em ${key}`);
      }
      urls.add(url);
    }
    return entries;
  } catch (error) {
    return warnHeroProps('erro ao buscar ou interpretar JSON', error);
  }
}

export function registerAnims(scene: Phaser.Scene, manifest: ManifestEntry[]): void {
  for (const e of manifest) {
    if (e.type !== 'sheet' || e.key === 'tiles' || e.key.startsWith('hero_prop_')) continue;
    scene.anims.create({
      key: e.key,
      frames: scene.anims.generateFrameNumbers(e.key, { start: 0, end: e.frames! - 1 }),
      frameRate: 10,
      repeat: -1,
    });
  }
}
