import { expect, it } from 'vitest';
import shell from '../../../docs/fixtures/shell.sample.json';
import detail from '../../../docs/fixtures/thread-detail.sample.json';
import type { T3Projection, T3Shell, T3Thread } from '../t3/api';
import { selectHeroes } from './heroes';

const { threads } = shell as T3Shell;
const root = threads.find(thread => thread.id === '00000000-0000-4000-8000-000000000001')!;
const child = threads.find(thread => thread.id === 'thread:subagent:abc0000000000001')!;
const now = new Date('2026-12-04T21:00:00.000Z');
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
const select = (thread: T3Thread, details = new Map<string, T3Projection>()) => selectHeroes({ threads: [thread], details, now });

it('shows a running thread as a thinking hero without detail', () => {
  expect(select({ ...root, status: 'running' })).toMatchObject([{
    id: root.id, state: 'trabalhando', activity: 'pensando', label: 'Pensando', detail: '', canMessage: true,
  }]);
});

it('excludes a settled completed root but includes the same recent unsettled root', () => {
  const thread = { ...root, status: 'completed', updatedAt: ago(3600), settledAt: ago(3500) };
  expect(select(thread)).toEqual([]);
  expect(select({ ...thread, settledAt: null })).toMatchObject([{
    id: root.id, state: 'concluido', activity: 'nenhuma', label: 'Concluído', detail: '',
  }]);
});

it('includes a recent root even when its clock is a few seconds ahead', () => {
  const thread = { ...root, status: 'completed', updatedAt: ago(-5), settledAt: null };
  expect(select(thread)).toMatchObject([{ id: root.id }]);
  expect(select({ ...thread, updatedAt: ago(-61) })).toEqual([]);
});

it('normalizes root metadata and keeps native agent metadata separate', () => {
  const url = 'https://example.com/pull/7';
  const agent = { id: 'native', origin: 'provider_native' as const, childThreadId: null, title: 'Auxiliar', model: null,
    status: 'running', progress: null, startedAt: null };
  const projection = { turnItems: [], subagents: [agent], providerTurns: [], messages: [] };
  const thread = { ...root, settledAt: null, updatedAt: ago(1), lastVisitedAt: ago(5), pinnedAt: ago(100),
    modelSelection: { model: 'm', options: [{ id: 'reasoningEffort', value: 'high' }] }, branch: 'feature', worktreePath: '/tmp/feature',
    pullRequests: [{ url, number: 7, state: 'open', title: 'Teste' }, { title: 'No URL' }], linkedPullRequest: { url },
    hasActionableProposedPlan: true, lastError: ` ${'x'.repeat(241)} `, usageLimitResetAt: ago(-5),
    activityRunStartedAt: ago(3), latestRunStartedAt: ago(4), interactionMode: 'plan' };
  expect(select(thread, new Map([[root.id, projection]]))).toMatchObject([
    { id: root.id, reasoningLevel: 'high', branch: 'feature', isWorktree: true, pinned: true, unread: true,
      pullRequests: [{ url, number: 7, state: 'open', title: 'Teste' }], startedAt: ago(3), updatedAt: ago(1),
      hasProposedPlan: true, lastError: 'x'.repeat(240), usageLimitResetAt: ago(-5), interactionMode: 'plan' },
    { id: 'native', reasoningLevel: '', branch: 'feature', isWorktree: true, pinned: false, unread: false,
      pullRequests: [], startedAt: null, updatedAt: ago(1), hasProposedPlan: false, interactionMode: 'default' },
  ]);
});

it('includes a child completed 10 s ago, but not one completed 60 s ago', () => {
  const thread = { ...child, status: 'completed', latestRunCompletedAt: ago(10) };
  expect(select(thread)).toMatchObject([{ id: child.id, state: 'concluido' }]);
  expect(select({ ...thread, latestRunCompletedAt: ago(60) })).toEqual([]);
});

it('prioritizes pending runtime requests and actionable plans over running', () => {
  const request = { id: 'req', kind: 'user_input' };
  expect(select({ ...root, status: 'running', pendingRuntimeRequest: request })).toMatchObject([{
    state: 'esperando_voce', label: '! Precisa de você', activity: 'nenhuma',
  }]);
  expect(select({ ...root, status: 'running', hasActionableProposedPlan: true })).toMatchObject([{ state: 'esperando_voce' }]);
});

it('includes only active native agents and does not duplicate a thread hero', () => {
  const projection = detail.projection as T3Projection;
  const id = 'thread:subagent:abc0000000000017';
  const agent = projection.subagents.find(subagent => subagent.childThreadId === id)!;
  expect(agent.status).toBe('running');
  const details = new Map([[root.id, projection]]);
  expect(select(root, details)).toMatchObject([
    { id: root.id }, { id, parentId: root.id, role: 'batedor', state: 'trabalhando', activity: 'lendo', canMessage: false, mana: null },
  ]);
  const completed = new Map([[root.id, { ...projection, subagents: [{ ...agent, status: 'completed' }] }]]);
  expect(select(root, completed).map(hero => hero.id)).toEqual([root.id]);
  const runningChild = { ...child, id, status: 'running' };
  expect(selectHeroes({ threads: [root, runningChild], details, now })).toMatchObject([
    { id: root.id }, { id, canMessage: true },
  ]);
});

it('includes a recent failed child only within the ten-minute window', () => {
  const thread = { ...child, status: 'failed', latestRunCompletedAt: ago(599) };
  expect(select(thread)).toMatchObject([{ state: 'falhou', label: 'Falhou' }]);
  expect(select({ ...thread, latestRunCompletedAt: ago(600) })).toEqual([]);
});

it('um herói raiz que falhou e já foi dispensado some do mapa na hora', () => {
  const failed = { ...root, status: 'failed', latestRunCompletedAt: ago(30), updatedAt: ago(30) };
  expect(select({ ...failed, settledAt: null })).toMatchObject([{ id: root.id, state: 'falhou' }]);
  expect(select({ ...failed, settledAt: ago(5) })).toEqual([]);
  // Para quem não é raiz, "dispensar" não existe: a falha recente continua visível.
  expect(select({ ...child, status: 'failed', latestRunCompletedAt: ago(30), settledAt: ago(5) })).toMatchObject([{ id: child.id, state: 'falhou' }]);
});

it('usa o provedor da seleção de modelo depois de um handoff e cai no provedor original sem ele', () => {
  const thread = { ...root, status: 'running', providerInstanceId: 'claudeAgent' };
  expect(select({ ...thread, modelSelection: { instanceId: 'antigravity', model: 'm' } })[0].provider).toBe('antigravity');
  expect(select({ ...thread, modelSelection: { instanceId: '', model: 'm' } })[0].provider).toBe('claudeAgent');
  expect(select({ ...thread, modelSelection: { model: 'm' } })[0].provider).toBe('claudeAgent');
  expect(select({ ...thread, modelSelection: null })[0].provider).toBe('claudeAgent');
  const projection = { turnItems: [], providerTurns: [], messages: [], subagents: [
    { id: 'native', origin: 'provider_native' as const, childThreadId: null, title: 'Auxiliar', model: null, status: 'running', progress: null, startedAt: null },
  ] };
  const heroes = select({ ...thread, modelSelection: { instanceId: 'antigravity', model: 'm' } }, new Map([[root.id, projection]]));
  expect(heroes.find(hero => hero.id === 'native')?.provider).toBe('antigravity');
});

it('conversas arquivadas e os ajudantes delas não aparecem', () => {
  const archived = { ...root, status: 'running', archivedAt: ago(10) };
  const agent = { id: 'native', origin: 'provider_native' as const, childThreadId: null, title: 'Auxiliar', model: null,
    status: 'running', progress: null, startedAt: null };
  const projection = { turnItems: [], providerTurns: [], messages: [], subagents: [agent] };
  expect(select(archived, new Map([[root.id, projection]]))).toEqual([]);
  expect(select({ ...archived, archivedAt: null })).toHaveLength(1);
  expect(select({ ...archived, archivedAt: undefined })).toHaveLength(1);
});
