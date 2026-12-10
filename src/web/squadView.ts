import type { CampaignRun, CampaignStatus, SquadRecipe, SquadStageRecipe } from '../shared/types';

export const campaignStatusText: Record<CampaignStatus, string> = {
  rodando: 'Em andamento', esperando_voce: 'Precisa de você', aguardando_aprovacao: 'Aguardando sua aprovação',
  aguardando_entrega: 'Pronta para entrega', pausada_erro: 'Pausada por erro', concluida: 'Concluída', cancelada: 'Cancelada',
};

export const isActiveCampaign = ({ status }: CampaignRun) => status !== 'concluida' && status !== 'cancelada';
export const campaignCount = (campaigns: CampaignRun[] = []) => campaigns.filter(isActiveCampaign).length;
export const newestCampaigns = (campaigns: CampaignRun[] = []) => [...campaigns].sort((a, b) =>
  b.createdAt.localeCompare(a.createdAt) || b.updatedAt.localeCompare(a.updatedAt));
export const reviewRoundText = ({ reviewRound, maxReviewRounds }: CampaignRun) =>
  reviewRound > 0 ? `Revisão ${reviewRound}/${maxReviewRounds}` : '';
export const campaignBadge = (campaign: CampaignRun) => `⚔ ${campaign.currentStageIndex + 1}/${campaign.stages.length}`;

export function campaignSteps({ stages, runs }: CampaignRun) {
  const marks = { pendente: '○', rodando: '◉', esperando_voce: '◉', concluida: '✓', falhou: '!' };
  return stages.map(({ name, id }, index) => {
    const run = runs[index];
    return { id, threadId: run?.threadId, text: `${index + 1}. ${name} ${marks[run?.status ?? 'pendente']}` };
  });
}

export function campaignGroups(campaigns: CampaignRun[], visibleIds: ReadonlySet<string>) {
  return campaigns.filter(isActiveCampaign).map(campaign => ({
    badge: campaignBadge(campaign),
    ids: [...new Set(campaign.runs.flatMap(({ threadId }) => threadId && visibleIds.has(threadId) ? [threadId] : []))],
  })).filter(({ ids }) => ids.length > 0);
}

export function deliveryThread(campaign: CampaignRun): string | null {
  if (campaign.status !== 'aguardando_entrega' && !campaign.branch && !campaign.worktreePath) return null;
  const runs = campaign.runs.filter(run => run.role === 'implementador' && run.threadId);
  return (runs.find(run => campaign.stages[run.stageIndex]?.worktreeMode === 'create') ?? runs[0])?.threadId ?? null;
}

export type StageOverride = Partial<Pick<SquadStageRecipe, 'provider' | 'model' | 'reasoning' | 'gateBeforeNext'>>;

export function campaignStartBody(projectId: string, recipe: SquadRecipe, goal: string, title: string, base: string,
  overrides: Record<number, StageOverride>) {
  const stageOverrides = recipe.stages.flatMap((_, stageIndex) => overrides[stageIndex]
    ? [{ ...overrides[stageIndex], stageIndex }] : []);
  return { projectId, recipeId: recipe.id, goal: goal.trim(), title: title.trim() || undefined,
    worktreeBase: base.trim() || 'HEAD', stageOverrides };
}
