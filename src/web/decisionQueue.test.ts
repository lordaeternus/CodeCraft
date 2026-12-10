import { describe, expect, it } from 'vitest';
import type { HeroView, WorldState } from '../shared/types';
import { buildDecisionQueue, decisionIndex } from './decisionQueue';
import { demoWorld } from './demo';

function hero(id: string, patch: Partial<HeroView> = {}): HeroView {
  return {
    id, projectId: 'projeto', parentId: null, title: id, state: 'esperando_voce',
    role: 'lider', provider: '', model: '', reasoningLevel: '', activity: 'nenhuma',
    label: '', detail: '', mana: null, canMessage: true, startedAt: null, updatedAt: '2026-12-05T12:00:00Z',
    branch: null, isWorktree: false, pullRequests: [], hasProposedPlan: false, lastError: null,
    usageLimitResetAt: null, pinned: false, unread: false, interactionMode: 'default', ...patch,
  };
}

function queue(...allHeroes: HeroView[]) {
  const world: WorldState = {
    t3: { status: 'ok', message: '', environmentId: null }, generatedAt: '',
    allHeroes, heroes: [], projects: [], stats: { goldToday: 0, running: 0, needsYou: 0, failed: 0, hiddenNeedsYou: 0 },
  };
  return buildDecisionQueue(world);
}

const delivery = { state: 'concluido', isWorktree: true } as const;

describe('buildDecisionQueue', () => {
  it('prioriza perguntas, depois planos e por último entregas', () => {
    const items = queue(hero('entrega', { ...delivery, updatedAt: '2026-12-01T12:00:00Z' }),
      hero('plano', { hasProposedPlan: true, updatedAt: '2026-12-02T12:00:00Z' }), hero('pergunta'));
    expect(items.map(({ kind, priority }) => [kind, priority])).toEqual([['pergunta', 0], ['plano', 1], ['entrega', 3]]);
  });

  it('uma conversa com pergunta pendente e plano proposto é uma pergunta, antes dos planos', () => {
    const world = { t3: { status: 'ok' as const, message: '', environmentId: null }, generatedAt: '', heroes: [], projects: [],
      stats: { goldToday: 0, running: 0, needsYou: 0, failed: 0, hiddenNeedsYou: 0 },
      allHeroes: [hero('plano', { hasProposedPlan: true, updatedAt: '2026-12-01T12:00:00Z' }), hero('ambos', { hasProposedPlan: true })] };
    expect(buildDecisionQueue(world).map(({ threadId, kind }) => [threadId, kind])).toEqual([['plano', 'plano'], ['ambos', 'plano']]);
    const items = buildDecisionQueue(world, new Set(['ambos']));
    expect(items.map(({ threadId, kind, priority }) => [threadId, kind, priority])).toEqual([['ambos', 'pergunta', 0], ['plano', 'plano', 1]]);
  });

  it('insere apenas portões aguardando aprovação entre os planos e as entregas', () => {
    const world = demoWorld(0);
    const items = buildDecisionQueue({ ...world, allHeroes: [hero('pergunta'), hero('plano', { hasProposedPlan: true }), hero('entrega', delivery)] });
    expect(items.map(({ kind, priority }) => [kind, priority])).toEqual([
      ['pergunta', 0], ['plano', 1], ['portao_esquadrao', 2], ['entrega', 3],
    ]);
    expect(items[2]).toMatchObject({ campaignId: 'demo-campaign-7', threadId: 'demo-7-0', projectTitle: 'CodeCraft' });
  });

  it('ordena do mais antigo para o mais recente dentro de uma prioridade', () => {
    const items = queue(hero('recente'), hero('antiga', { updatedAt: '2026-12-05T10:00:00Z' }),
      hero('intermediária', { updatedAt: '2026-12-05T08:30:00-03:00' }));
    expect(items.map(({ threadId }) => threadId)).toEqual(['antiga', 'intermediária', 'recente']);
  });

  it('só inclui entregas concluídas em ramo isolado de conversas raiz', () => {
    const items = queue(hero('raiz', delivery), hero('ajudante', { ...delivery, parentId: 'raiz' }),
      hero('sem-ramo', { state: 'concluido' }), hero('em-andamento', { ...delivery, state: 'trabalhando' }));
    expect(items.map(({ threadId }) => threadId)).toEqual(['raiz']);
  });
});

it('mantém a decisão selecionada ou usa sua posição anterior sem pular nem sair da fila', () => {
  const [a, b, c] = queue(hero('a'), hero('b'), hero('c'));
  expect(decisionIndex([b, c], b.key, 1)).toBe(0);
  expect(decisionIndex([a, c], b.key, 1)).toBe(1);
  expect(decisionIndex([a, b], c.key, 2)).toBe(1);
  expect(decisionIndex([], c.key, 2)).toBe(0);
});
