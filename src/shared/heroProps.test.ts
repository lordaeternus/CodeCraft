import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { loadHeroPropsManifest, registerAnims } from '../web/game/anims';
import type { ManifestEntry } from '../web/game/boot';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));
const prefix = 'assets/hero-props/';
const manifestText = readFileSync(join(publicDir, `${prefix}manifest.json`), 'utf8');
const manifest: ManifestEntry[] = JSON.parse(manifestText);
const sheet = { type: 'sheet', width: 192, height: 64, frameWidth: 64, frameHeight: 64, frames: 3 } as const;

function mockManifest(body: string, status = 200) {
  const fetch = vi.fn().mockResolvedValue(new Response(body, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('o catálogo publica quatro folhas RGBA de três quadros em até 64 KiB, com créditos', () => {
  expect(manifest.map(({ key }) => key).sort()).toEqual([
    'hero_prop_bench', 'hero_prop_compass', 'hero_prop_lens', 'hero_prop_order',
  ]);
  expect(new Set(manifest.map(({ url }) => url)).size).toBe(4);
  let bytes = 0;
  for (const entry of manifest) {
    expect(entry).toMatchObject(sheet);
    expect(entry.url.startsWith(prefix)).toBe(true);
    expect(entry.url).not.toContain('..');
    const png = readFileSync(join(publicDir, entry.url));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.toString('ascii', 12, 16)).toBe('IHDR');
    expect(png.readUInt32BE(16)).toBe(192);
    expect(png.readUInt32BE(20)).toBe(64);
    expect(png[25]).toBe(6); // RGBA
    bytes += png.length;
  }
  expect(bytes).toBeLessThanOrEqual(65_536);
  expect(readFileSync(join(publicDir, `${prefix}CREDITS.md`), 'utf8').trim()).not.toBe('');
});

test('carrega o catálogo opcional válido', async () => {
  const fetch = mockManifest(manifestText);
  await expect(loadHeroPropsManifest()).resolves.toEqual(manifest);
  expect(fetch).toHaveBeenCalledWith(`${prefix}manifest.json`);
});

const [first, second, ...rest] = manifest;
const withFirst = (patch: Partial<ManifestEntry>) => [{ ...first, ...patch }, second, ...rest];

test.each([
  ['lista incompleta', manifest.slice(1)],
  ['objeto em vez de lista', { entries: manifest }],
  ['entrada nula', [null, second, ...rest]],
  ['chave desconhecida', withFirst({ key: 'hero_prop_unknown' })],
  ['chave duplicada', withFirst({ key: second.key })],
  ['URL duplicada', withFirst({ url: second.url })],
  ['imagem solta', withFirst({ type: 'image' })],
  ['caminho ascendente', withFirst({ url: `${prefix}../bench.png` })],
  ['caminho ascendente codificado', withFirst({ url: `${prefix}%2e%2e/bench.png` })],
  ['caminho absoluto', withFirst({ url: `/${first.url}` })],
  ['URL absoluta', withFirst({ url: `https://example.test/${first.url}` })],
  ...(['width', 'height', 'frameWidth', 'frameHeight', 'frames'] as const).map(
    (field) => [`${field} incorreto`, withFirst({ [field]: 1 })] as const,
  ),
] as const)('ignora o catálogo inteiro: %s', async (_case, entries) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  mockManifest(JSON.stringify(entries));
  await expect(loadHeroPropsManifest()).resolves.toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
});

test('ignora JSON malformado', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  mockManifest('{');
  await expect(loadHeroPropsManifest()).resolves.toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
});

test('ignora erro HTTP mesmo com um corpo válido', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  mockManifest(manifestText, 404);
  await expect(loadHeroPropsManifest()).resolves.toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
});

test('ignora erro de rede', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Falha de rede')));
  await expect(loadHeroPropsManifest()).resolves.toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
});

test('registra animações de outras folhas, mas não dos acessórios', () => {
  const anims = { create: vi.fn(), generateFrameNumbers: vi.fn().mockReturnValue([]) };
  registerAnims({ anims } as unknown as Parameters<typeof registerAnims>[0], [
    ...manifest, { ...first, key: 'knight_idle', frames: 6 },
  ]);
  expect(anims.generateFrameNumbers).toHaveBeenCalledExactlyOnceWith('knight_idle', { start: 0, end: 5 });
  expect(anims.create).toHaveBeenCalledExactlyOnceWith({ key: 'knight_idle', frames: [], frameRate: 10, repeat: -1 });
});
