import { expect, it } from 'vitest';
import { BUILTIN_RECIPES } from './presets';

const PLACEHOLDERS = new Set(['objetivo', 'saida_anterior', 'ramo', 'worktree', 'arquivos', 'diff_resumo']);

it('Y13: há cinco receitas padrão, com ids únicos e as duas de engenharia no fim', () => {
  expect(BUILTIN_RECIPES).toHaveLength(5);
  expect(BUILTIN_RECIPES.map(recipe => recipe.id)).toEqual(['entrega-completa', 'caca-bug', 'auditoria-leitura', 'pr-pronto', 'refatoracao-segura']);
  expect(new Set(BUILTIN_RECIPES.map(recipe => recipe.id)).size).toBe(5);
  expect(BUILTIN_RECIPES.every(recipe => recipe.builtIn)).toBe(true);
});

it('Y13: todas as receitas respeitam os limites do motor e só usam variáveis conhecidas', () => {
  for (const recipe of BUILTIN_RECIPES) {
    expect(recipe.name.trim() && recipe.name.length <= 80).toBeTruthy();
    expect(recipe.stages.length).toBeGreaterThanOrEqual(1);
    expect(recipe.stages.length).toBeLessThanOrEqual(6);
    for (const [index, stage] of recipe.stages.entries()) {
      for (const [, name] of stage.promptTemplate.matchAll(/\{\{(\w+)\}\}/g)) expect(PLACEHOLDERS.has(name)).toBe(true);
      if (!stage.reviewLoop) continue;
      expect(stage.reviewLoop.targetStageIndex).toBeGreaterThanOrEqual(0);
      expect(stage.reviewLoop.targetStageIndex).toBeLessThan(index);
      expect(stage.reviewLoop.maxRounds).toBeLessThanOrEqual(2);
      expect(stage.promptTemplate).toContain('{{diff_resumo}}');
      expect(stage.worktreeMode).toBe('reuse_prev');
    }
  }
});

it('Y13: pr-pronto e refatoracao-segura seguem o desenho do plano', () => {
  const pr = BUILTIN_RECIPES.find(recipe => recipe.id === 'pr-pronto')!;
  expect(pr.stages.map(stage => [stage.role, stage.worktreeMode])).toEqual([['implementador', 'create'], ['revisor', 'reuse_prev'], ['lider', 'reuse_prev']]);
  expect(pr.stages[1]).toMatchObject({ reviewLoop: { targetStageIndex: 0, maxRounds: 2 }, gateBeforeNext: 'manual' });
  expect(pr.stages[2].promptTemplate).toContain('não faça commit nem push');
  const refactor = BUILTIN_RECIPES.find(recipe => recipe.id === 'refatoracao-segura')!;
  expect(refactor.stages.map(stage => [stage.role, stage.worktreeMode])).toEqual([['batedor', 'none'], ['implementador', 'create'], ['revisor', 'reuse_prev']]);
  expect(refactor.stages[0].promptTemplate).toContain('somente leitura');
  expect(refactor.stages[2].reviewLoop).toEqual({ targetStageIndex: 1, maxRounds: 2 });
});
