import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CampaignRun } from '../../shared/types';
import { BUILTIN_RECIPES } from '../../shared/presets';
import { fileSquadStore } from './store';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guarnicao-test-'));
  file = path.join(dir, 'squads.json');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('mescla receitas padrão intactas e mantém somente as 40 campanhas mais recentes no disco', () => {
  const store = fileSquadStore(file);
  expect(store.load()).toEqual({ recipes: BUILTIN_RECIPES, campaigns: [] });
  expect(fs.existsSync(file)).toBe(false);
  const [preset] = BUILTIN_RECIPES;
  const custom = { ...preset, id: 'personalizada', builtIn: false };
  const campaigns = Array.from({ length: 45 }, (_, i) => ({
    id: String(i), createdAt: new Date(i).toISOString(), updatedAt: new Date(45 - i).toISOString(),
  }) as CampaignRun);
  store.save({ recipes: [{ ...preset, name: 'Outra', builtIn: false }, custom], campaigns });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(saved.campaigns.map((c: CampaignRun) => c.id)).toEqual(Array.from({ length: 40 }, (_, i) => String(44 - i)));
  expect(saved.recipes).toEqual([...BUILTIN_RECIPES, custom]);
  expect(fileSquadStore(file).load()).toEqual(saved);
});

it('troca o arquivo com rename e preserva a versão anterior se o rename falhar', () => {
  const store = fileSquadStore(file);
  const state = store.load();
  store.save(state);
  const original = fs.readFileSync(file, 'utf8');
  const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
    expect(to).toBe(file);
    expect(from).not.toBe(file);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(fs.readFileSync(from, 'utf8')).toContain('Personalizada');
    throw new Error('Falha simulada');
  });
  expect(() => store.save({ ...state, recipes: [{ ...BUILTIN_RECIPES[0], name: 'Personalizada', id: 'custom', builtIn: false }] }))
    .toThrow('Falha simulada');
  expect(rename).toHaveBeenCalledOnce();
  expect(fs.readFileSync(file, 'utf8')).toBe(original);
  expect(fs.readdirSync(dir)).toEqual(['squads.json']);
});

it('JSON corrompido ou inválido volta ao estado padrão em vez de lançar erro', () => {
  for (const content of ['{', '', 'null', '{"recipes":[]}', '{"recipes":1,"campaigns":[]}']) {
    fs.writeFileSync(file, content);
    expect(fileSquadStore(file).load()).toEqual({ recipes: BUILTIN_RECIPES, campaigns: [] });
  }
});

it('ao cortar em 40, preserva todas as campanhas ativas, mesmo as mais antigas', () => {
  const store = fileSquadStore(file);
  const campaigns = Array.from({ length: 50 }, (_, i) => ({
    id: String(i), createdAt: new Date(i * 1000).toISOString(), updatedAt: new Date(i * 1000).toISOString(),
    status: i === 0 ? 'rodando' : i === 1 ? 'aguardando_entrega' : i === 2 ? 'pausada_erro' : i === 3 ? 'esperando_voce' : i === 4 ? 'aguardando_aprovacao' : 'concluida',
  }) as CampaignRun);
  store.save({ recipes: [], campaigns });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).campaigns as CampaignRun[];
  expect(saved).toHaveLength(40);
  for (const id of ['0', '1', '2', '3', '4']) expect(saved.map(c => c.id)).toContain(id);
  // As 35 vagas restantes ficam com as concluídas mais recentes, em ordem da mais nova para a mais antiga.
  expect(saved.slice(0, 35).map(c => c.id)).toEqual(Array.from({ length: 35 }, (_, i) => String(49 - i)));
  expect(saved.slice(35).map(c => c.id)).toEqual(['4', '3', '2', '1', '0']);
});

it('com mais de 40 campanhas ativas, mantém todas e descarta as encerradas', () => {
  const store = fileSquadStore(file);
  const campaigns = Array.from({ length: 45 }, (_, i) => ({
    id: String(i), createdAt: new Date(i * 1000).toISOString(), status: i % 2 === 0 ? 'rodando' : 'concluida',
  }) as CampaignRun);
  // 23 ativas (pares) + 22 encerradas: cabem todas as ativas e 17 encerradas.
  store.save({ recipes: [], campaigns });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).campaigns as CampaignRun[];
  expect(saved.filter(c => c.status === 'rodando')).toHaveLength(23);
  expect(saved).toHaveLength(40);
  const many = Array.from({ length: 45 }, (_, i) => ({ id: String(i), createdAt: new Date(i * 1000).toISOString(), status: 'rodando' }) as CampaignRun);
  store.save({ recipes: [], campaigns: many });
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).campaigns).toHaveLength(45);
});
