import { expect, test } from 'vitest';
import type { ModelOption } from '../shared/types';
import { modelKey, pickerModels } from './modelPick';

const opus: ModelOption = { provider: 'claudeAgent', model: 'claude-opus-5-5', label: 'Claude Opus 5.5' };
const sonnet: ModelOption = { provider: 'claudeAgent', model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' };
const fable: ModelOption = { provider: 'claudeAgent', model: 'claude-fable-5-2', label: 'Claude Fable 5.2' };
const neon: ModelOption = { provider: 'antigravity', model: 'gemini-4-neon', label: 'Gemini 4 Neon' };
const catalog = { favorites: [opus, neon], all: [opus, sonnet, fable, neon] };
const keys = (options: ModelOption[]) => options.map(modelKey);

test('mostra os favoritos de todos os provedores e o modelo atual, sem repetir', () => {
  expect(keys(pickerModels(catalog, sonnet, '', false))).toEqual(keys([opus, neon, sonnet]));
  expect(keys(pickerModels(catalog, opus, '', false))).toEqual(keys([opus, neon]));
});

test('"ver todos" e a busca abrem o catálogo inteiro', () => {
  expect(keys(pickerModels(catalog, opus, '', true))).toEqual(keys([opus, neon, sonnet, fable]));
  expect(pickerModels(catalog, opus, 'fable', false)).toEqual([fable]);
});

test('a busca ignora acentos e maiúsculas e acha pelo provedor', () => {
  const rapido: ModelOption = { provider: 'claudeAgent', model: 'modelo-veloz', label: 'Modelo Rápido' };
  expect(pickerModels({ favorites: [], all: [opus, rapido] }, opus, 'RAPIDO', false)).toEqual([rapido]);
  expect(pickerModels(catalog, opus, 'antigravity', false)).toEqual([neon]);
});

test('o mesmo slug em dois provedores conta como dois modelos', () => {
  const twin: ModelOption = { ...opus, provider: 'pi', label: 'Opus no Pi' };
  expect(pickerModels({ favorites: [opus, twin], all: [] }, opus, '', false)).toEqual([opus, twin]);
});
