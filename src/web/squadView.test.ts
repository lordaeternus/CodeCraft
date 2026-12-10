import { describe, expect, it } from 'vitest';
import { demoSquads } from './demo';
import { campaignBadge, campaignCount, campaignGroups, campaignStartBody, campaignStatusText, campaignSteps, deliveryThread, newestCampaigns, reviewRoundText } from './squadView';

const { campaigns: [running, waiting], recipes: [recipe] } = demoSquads();

describe('squadView', () => {
  it('traduz o estado e mostra o passo atual e a conversa de cada etapa', () => {
    expect(campaignStatusText[waiting.status]).toBe('Aguardando sua aprovação');
    expect(campaignBadge(running)).toBe('⚔ 2/3');
    expect(reviewRoundText(running)).toBe('');
    expect(reviewRoundText({ ...running, reviewRound: 1 })).toBe('Revisão 1/2');
    const campaigns = [waiting, running];
    expect(newestCampaigns(campaigns)).toEqual([running, waiting]);
    expect(campaigns).toEqual([waiting, running]);
    expect(campaignSteps(running).map(({ text, threadId }) => [text, threadId])).toEqual([
      ['1. Planejamento ✓', 'demo-0-0'], ['2. Implementação ◉', 'demo-0-1'], ['3. Revisão adversarial ○', null],
    ]);
  });

  it('ignora campanhas encerradas e liga apenas heróis presentes, sem duplicatas', () => {
    const canceled = { ...waiting, status: 'cancelada' } as const;
    const finished = { ...running, status: 'concluida' } as const;
    expect(campaignCount([running, waiting, canceled, finished])).toBe(2);
    expect(campaignCount()).toBe(0);
    expect(campaignGroups([{ ...running, runs: [...running.runs, running.runs[1]] }, canceled],
      new Set(['demo-0-0', 'demo-0-1', 'demo-7-0']))).toEqual([{ badge: '⚔ 2/3', ids: ['demo-0-0', 'demo-0-1'] }]);
    expect(campaignGroups([running, waiting], new Set(['demo-0-1']))).toEqual([{ badge: '⚔ 2/3', ids: ['demo-0-1'] }]);
  });

  it('abre o boletim pela conversa do implementador em vez da etapa atual', () => {
    expect(deliveryThread({ ...running, currentStageIndex: 2, status: 'aguardando_entrega' })).toBe('demo-0-1');
    expect(deliveryThread(waiting)).toBeNull();
  });

  it('envia dados limpos e só personalizações de etapas da receita', () => {
    expect(campaignStartBody('p1', recipe, ' Entregar ', ' ', ' ', {
      1: { provider: 'demo', model: 'modelo', reasoning: 'alto', gateBeforeNext: 'manual' },
      5: { gateBeforeNext: 'auto' },
    })).toEqual({ projectId: 'p1', recipeId: recipe.id, goal: 'Entregar', title: undefined, worktreeBase: 'HEAD',
      stageOverrides: [{ stageIndex: 1, provider: 'demo', model: 'modelo', reasoning: 'alto', gateBeforeNext: 'manual' }] });
  });
});
