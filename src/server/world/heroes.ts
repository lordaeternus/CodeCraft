import type { HeroState, HeroView, PullRequestSummary } from '../../shared/types';
import type { T3Projection, T3Thread } from '../t3/api';
import { activityFromProgress, deriveActivity } from './activity';
import { manaOf } from './chat';
import { inferRole } from './roles';

export const ACTIVE_STATUSES: ReadonlySet<string> = new Set(['preparing', 'queued', 'starting', 'running', 'waiting']);

export function needsUser(thread: T3Thread): boolean {
  return thread.pendingRuntimeRequest != null || thread.hasActionableProposedPlan === true;
}

/** Provedor atual da conversa: depois de um handoff, o `instanceId` da seleção de modelo vale mais que o provedor original. */
export function providerOf(thread: T3Thread): string {
  return thread.modelSelection?.instanceId || thread.providerInstanceId;
}

export function heroStateOf(thread: T3Thread): HeroState {
  if (needsUser(thread)) return 'esperando_voce';
  if (ACTIVE_STATUSES.has(thread.status)) return 'trabalhando';
  switch (thread.status) {
    case 'completed': return 'concluido';
    case 'failed': return 'falhou';
    case 'interrupted': case 'cancelled': case 'rolled_back': return 'interrompido';
    default: return 'ocioso';
  }
}

const stateLabels: Record<Exclude<HeroState, 'trabalhando'>, string> = {
  esperando_voce: '! Precisa de você', concluido: 'Concluído', falhou: 'Falhou', interrompido: 'Interrompido', ocioso: '',
};

export function threadMetadata(thread: T3Thread) {
  const effort = thread.modelSelection?.options?.find(option =>
    ['effort', 'thinking', 'thought_level', 'reasoningEffort'].includes(option.id))?.value;
  const pullRequests = new Map<string, PullRequestSummary>();
  for (const pr of [...(thread.pullRequests ?? []), thread.linkedPullRequest]) {
    const url = pr?.url?.trim();
    if (url && !pullRequests.has(url)) {
      pullRequests.set(url, { url, number: pr?.number ?? null, title: pr?.title ?? '', state: pr?.state ?? '' });
    }
  }
  return {
    reasoningLevel: effort == null ? '' : String(effort),
    branch: thread.branch ?? null,
    isWorktree: Boolean(thread.worktreePath),
    pullRequests: [...pullRequests.values()],
    pinned: Boolean(thread.pinnedAt),
    unread: thread.settledAt === null && thread.lastVisitedAt != null
      && Date.parse(thread.updatedAt) > Date.parse(thread.lastVisitedAt),
  };
}

export interface HeroInputs { threads: T3Thread[]; details: Map<string, T3Projection>; now: Date }

export function selectHeroes({ threads, details, now }: HeroInputs): HeroView[] {
  const isRecent = (timestamp: string | null, limitMs: number) => {
    if (timestamp === null) return false;
    const age = now.getTime() - Date.parse(timestamp);
    return Number.isFinite(age) && age >= -60_000 && age < limitMs;
  };
  const heroes = new Map<string, HeroView>();
  for (const thread of threads) {
    if (thread.archivedAt != null) continue;
    const { id, title, projectId, settledAt, updatedAt, latestRunCompletedAt } = thread;
    const parentId = thread.lineage.parentThreadId;
    const isRoot = parentId === null;
    const state = heroStateOf(thread);
    if (!(state === 'trabalhando' || state === 'esperando_voce'
      || (isRoot && settledAt === null && isRecent(updatedAt, 6 * 60 * 60 * 1000))
      || (!isRoot && state === 'concluido' && isRecent(latestRunCompletedAt, 25_000))
      || (state === 'falhou' && (!isRoot || settledAt === null) && isRecent(latestRunCompletedAt, 10 * 60 * 1000)))) continue;
    const projection = details.get(id);
    const role = inferRole(title, isRoot);
    const activity = state === 'trabalhando'
      ? deriveActivity(projection?.turnItems ?? [])
      : { activity: 'nenhuma' as const, label: stateLabels[state], detail: '' };
    heroes.set(id, {
      id, projectId, parentId, title, role, provider: providerOf(thread),
      model: thread.modelSelection?.model ?? '', state, canMessage: true, mana: projection ? manaOf(projection) : null,
      ...activity, ...threadMetadata(thread),
      startedAt: thread.activityRunStartedAt ?? thread.latestRunStartedAt ?? null, updatedAt,
      hasProposedPlan: thread.hasActionableProposedPlan === true,
      lastError: typeof thread.lastError === 'string' ? thread.lastError.trim().slice(0, 240) || null : null,
      usageLimitResetAt: thread.usageLimitResetAt ?? null,
      interactionMode: thread.interactionMode ?? 'default',
    });
  }
  const byId = new Map(threads.map(thread => [thread.id, thread]));
  for (const [parentId, projection] of details) {
    const parent = byId.get(parentId);
    if (!parent || parent.archivedAt != null) continue;
    for (const subagent of projection.subagents) {
      if (subagent.origin !== 'provider_native' || !['pending', 'running', 'waiting'].includes(subagent.status)) continue;
      const id = subagent.childThreadId ?? subagent.id;
      if (heroes.has(id)) continue;
      const role = inferRole(subagent.title, false);
      heroes.set(id, {
        id, projectId: parent.projectId, parentId, title: subagent.title, role,
        provider: providerOf(parent), model: subagent.model ?? '', state: 'trabalhando',
        ...activityFromProgress(subagent.progress), mana: null, canMessage: false,
        reasoningLevel: '', startedAt: subagent.startedAt, updatedAt: subagent.startedAt ?? parent.updatedAt,
        branch: parent.branch ?? null, isWorktree: Boolean(parent.worktreePath), pullRequests: [],
        hasProposedPlan: false, lastError: null, usageLimitResetAt: null, pinned: false, unread: false,
        interactionMode: 'default',
      });
    }
  }
  return [...heroes.values()].sort((a, b) => a.id.localeCompare(b.id));
}
