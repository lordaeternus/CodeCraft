import type { WorldState } from '../shared/types';

export type DecisionKind = 'pergunta' | 'plano' | 'portao_esquadrao' | 'entrega';

export interface DecisionItem {
  key: string;
  kind: DecisionKind;
  priority: number;
  title: string;
  projectTitle: string;
  threadId?: string;
  campaignId?: string;
  updatedAt: string;
}

const NO_QUESTIONS: ReadonlySet<string> = new Set();

/**
 * `questionThreadIds`: conversas que, segundo a leitura completa da conversa, têm perguntas pendentes.
 * Pergunta vem antes de plano: com os dois ao mesmo tempo, o plano não pode ser aprovado antes de responder.
 */
export function buildDecisionQueue(world: WorldState, questionThreadIds: ReadonlySet<string> = NO_QUESTIONS): DecisionItem[] {
  const projects = new Map(world.projects.map(({ id, title }) => [id, title]));
  const queue: DecisionItem[] = [];
  for (const hero of world.allHeroes) {
    const kind = hero.state === 'esperando_voce' ? (hero.hasProposedPlan && !questionThreadIds.has(hero.id) ? 'plano' : 'pergunta')
      : hero.state === 'concluido' && hero.isWorktree && hero.parentId === null ? 'entrega' : null;
    if (!kind) continue;
    queue.push({ key: `thread:${hero.id}`, kind, priority: kind === 'pergunta' ? 0 : kind === 'plano' ? 1 : 3,
      title: hero.title, projectTitle: projects.get(hero.projectId) ?? 'Projeto', threadId: hero.id, updatedAt: hero.updatedAt });
  }
  for (const campaign of world.campaigns ?? []) {
    if (campaign.status !== 'aguardando_aprovacao') continue;
    queue.push({ key: `campaign:${campaign.id}:${campaign.currentStageIndex}:${campaign.updatedAt}`, kind: 'portao_esquadrao',
      priority: 2, title: campaign.title, projectTitle: campaign.projectTitle, campaignId: campaign.id,
      threadId: campaign.runs[campaign.currentStageIndex]?.threadId ?? undefined, updatedAt: campaign.updatedAt });
  }
  return queue.sort((a, b) => a.priority - b.priority || Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
}

export function decisionIndex(queue: readonly DecisionItem[], key: string | undefined, previousIndex: number): number {
  const index = queue.findIndex((item) => item.key === key);
  return index === -1 ? Math.max(0, Math.min(previousIndex, queue.length - 1)) : index;
}

export function isDecisionTextInput(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'));
}
