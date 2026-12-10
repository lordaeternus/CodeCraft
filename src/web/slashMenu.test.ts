import { expect, it } from 'vitest';
import type { SlashCommandView } from '../shared/types';
import { filterSlash, slashQuery } from './slashMenu';

const item = (name: string, description = ''): SlashCommandView => ({ name, description, hint: '', kind: 'comando' });

it('opens the menu only while the message is a single slash word', () => {
  expect(slashQuery('/')).toBe('');
  expect(slashQuery('/esq')).toBe('esq');
  for (const text of ['/esq ', 'oi /esq', '', '/a/b']) expect(slashQuery(text)).toBeNull();
});

it('lists names that start with the search first, then matches in the name or description', () => {
  const items = [item('revisar', 'Confere o esquadrão'), item('esquadrao'), item('compact', 'Resume'), item('esq-extra')];
  expect(filterSlash(items, 'esq').map(({ name }) => name)).toEqual(['esquadrao', 'esq-extra', 'revisar']);
  expect(filterSlash(items, 'resume').map(({ name }) => name)).toEqual(['compact']);
});

it('returns every item for an empty search and respects the limit', () => {
  const items = ['a', 'b', 'c'].map((name) => item(name));
  expect(filterSlash(items, '')).toHaveLength(3);
  expect(filterSlash(items, '', 2).map(({ name }) => name)).toEqual(['a', 'b']);
});
