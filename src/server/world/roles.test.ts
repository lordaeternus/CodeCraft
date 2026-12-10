import { expect, it } from 'vitest';
import { inferRole, normalize } from './roles';

it.each([
  ['Criar tela de login', true, 'lider'],
  ['Revisão adversarial: etapa R1', false, 'revisor'],
  ['Re-revisão: ajuste', false, 'revisor'],
  ['Implementar etapa R1: validação', false, 'implementador'],
  ['Pesquisar bibliotecas de formulário', false, 'batedor'],
  ['Explorar código de autenticação', false, 'batedor'],
  ['Revisar textos da página', true, 'lider'],
  ['[impl] revisar nomes', false, 'implementador'],
  ['[BUSCA] [rev] [impl] [plan]', true, 'revisor'],
  ['[busca] [impl] [plan]', true, 'batedor'],
  ['[impl] [plan]', true, 'implementador'],
  ['[plan] pesquisa', false, 'lider'],
] as const)('classifies %s (root: %s) as %s', (title, root, role) => {
  expect(inferRole(title, root)).toBe(role);
});

it('normalizes capitalization and accents', () => {
  expect(normalize('REVISÃO e Inspeção')).toBe('revisao e inspecao');
});
