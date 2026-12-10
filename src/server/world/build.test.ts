import { expect, it } from 'vitest';
import shellFixture from '../../../docs/fixtures/shell.sample.json';
import detail from '../../../docs/fixtures/thread-detail.sample.json';
import { MAX_HEROES_PER_PROJECT } from '../../shared/layout';
import type { T3Projection, T3Shell } from '../t3/api';
import { activeThreadIds, buildWorld, emptyWorld } from './build';

const shell = shellFixture as T3Shell;
const rootId = '00000000-0000-4000-8000-000000000001';
const base = shell.threads.find(thread => thread.id === rootId)!;
const inputs = { config: { rootFolder: '', hidden: [], slots: {} }, environmentId: 'env', details: new Map<string, T3Projection>() };

it('builds the three expected heroes and fills nine distinct slots from fixtures', () => {
  const now = new Date('2026-12-04T21:00:00.000Z');
  const details = new Map([[rootId, detail.projection as T3Projection]]);
  const world = buildWorld({ ...inputs, shell, details, now });
  expect(world.t3).toEqual({ status: 'ok', message: '', environmentId: 'env' });
  expect(world.generatedAt).toBe(now.toISOString());
  expect(world.heroes).toHaveLength(3);
  expect(world.heroes).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: rootId, role: 'lider', state: 'trabalhando', activity: 'testando', mana: { used: 224948, max: 1000000, inputTokens: 223955, cachedInputTokens: 223431, outputTokens: 993, reasoningOutputTokens: 0, cacheHitPercent: 100, promptCacheExpiresAt: '2026-12-04T21:51:51.172Z' }, canMessage: true }),
    expect.objectContaining({ id: 'thread:subagent:abc0000000000017', role: 'batedor', state: 'trabalhando', activity: 'lendo', canMessage: false, parentId: rootId }),
    expect.objectContaining({ id: '00000000-0000-4000-8000-000000000012', role: 'lider', state: 'concluido' }),
  ]));
  expect(world.projects.find(project => project.id === '00000000-0000-4000-8000-000000000002')?.running).toBe(2);
  expect(world.projects.map(project => project.slot).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  expect(world.stats).toMatchObject({ running: 2, needsYou: 0 });
});

it('counts only completed runs from the same local calendar day', () => {
  const now = new Date(2026, 11, 4, 10, 0);
  const today = new Date(2026, 11, 4, 0, 1).toISOString();
  const yesterday = new Date(2026, 11, 3, 23, 0).toISOString();
  const lastMonth = new Date(2026, 10, 4, 9, 0).toISOString();
  const threads = [
    { ...base, status: 'completed', latestRunCompletedAt: today },
    { ...base, id: 'yesterday', status: 'completed', latestRunCompletedAt: yesterday },
    { ...base, id: 'last-month', status: 'completed', latestRunCompletedAt: lastMonth },
    { ...base, id: 'missing', status: 'completed', latestRunCompletedAt: null },
    { ...base, id: 'failed', status: 'failed', latestRunCompletedAt: today },
    { ...base, id: 'child', lineage: { ...base.lineage, parentThreadId: rootId }, status: 'completed', latestRunCompletedAt: today },
  ];
  const args = { ...inputs, shell: { ...shell, threads }, now };
  expect(buildWorld(args).stats.goldToday).toBe(1);
  expect(buildWorld({ ...args, goldFloor: 4 }).stats.goldToday).toBe(4);
});

it('keeps all heroes and real stats while capping the visible yard', () => {
  const now = new Date('2026-12-04T21:00:00Z');
  const hidden = shell.projects.find(project => project.id !== base.projectId && project.archivedAt === null)!.id;
  const threads = [
    ...Array.from({ length: 13 }, (_, i) => ({ ...base, id: `request-${String(i).padStart(2, '0')}`, hasActionableProposedPlan: true })),
    { ...base, id: 'running', status: 'running' },
    { ...base, id: 'hidden', projectId: hidden, hasActionableProposedPlan: true },
    { ...base, id: 'hidden-failed', projectId: hidden, status: 'failed', latestRunCompletedAt: now.toISOString() },
  ];
  const config = { ...inputs.config, hidden: [hidden] };
  const world = buildWorld({ ...inputs, config, shell: { ...shell, threads }, now });
  expect(world.heroes).toHaveLength(MAX_HEROES_PER_PROJECT);
  const ids = world.heroes.map(hero => hero.id);
  expect(ids).toContain('request-00');
  expect(ids).not.toContain('request-12');
  expect(ids).not.toContain('hidden');
  expect(world.allHeroes).toHaveLength(16);
  expect(world.allHeroes.map(hero => hero.id)).toEqual(expect.arrayContaining(['request-12', 'hidden', 'running', 'hidden-failed']));
  expect(world.stats).toMatchObject({ running: 1, needsYou: 14, failed: 1, hiddenNeedsYou: 2 });
  expect(world.projects.find(project => project.id === base.projectId)?.overflowHeroes).toBe(2);
});

it('takes at most 16 threads, prioritizing waiting requests and plans before recency', () => {
  const threads = Array.from({ length: 20 }, (_, i) => ({
    ...base, id: `t${i}`, status: i < 3 ? 'completed' : ['running', 'preparing', 'queued', 'starting', 'waiting'][i % 5],
    hasActionableProposedPlan: i === 1, pendingRuntimeRequest: i === 0 ? { id: 'req', kind: 'user_input' } : null,
    updatedAt: new Date(2026, 11, 4, 10, i).toISOString(),
  }));
  expect(activeThreadIds({ ...shell, threads })).toEqual(['t1', 't0', ...Array.from({ length: 14 }, (_, i) => `t${19 - i}`)]);
});

it.each([
  ['offline', 'O T3 Code está fechado. Abra o T3 Code.'],
  ['sem_permissao', 'O CodeCraft não conseguiu permissão de leitura no T3 Code.'],
  ['incompativel', 'O T3 Code foi atualizado e mudou de formato. O CodeCraft precisa de ajuste.'],
  ['iniciando', 'Conectando ao T3 Code…'],
] as const)('builds an empty world for %s', (status, message) => {
  const now = new Date('2026-12-04T21:00:00Z');
  expect(emptyWorld(status, '', now)).toEqual({
    t3: { status, message, environmentId: null }, generatedAt: now.toISOString(), projects: [], heroes: [], allHeroes: [],
    stats: { goldToday: 0, running: 0, needsYou: 0, failed: 0, hiddenNeedsYou: 0 },
  });
});

it('no excesso do prédio, quem falhou passa na frente de quem só concluiu, e o mais recente vem primeiro', () => {
  const now = new Date('2026-12-04T21:00:00Z');
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
  const thread = (id: string, patch: object) => ({ ...base, id, hasActionableProposedPlan: false, pendingRuntimeRequest: null, settledAt: null, ...patch });
  const running = Array.from({ length: MAX_HEROES_PER_PROJECT - 1 }, (_, i) => thread(`run-${String(i).padStart(2, '0')}`, { status: 'running', updatedAt: ago(100 + i) }));
  const threads = [
    thread('done-new', { status: 'completed', latestRunCompletedAt: ago(10), updatedAt: ago(10) }),
    thread('failed-old', { status: 'failed', latestRunCompletedAt: ago(500), updatedAt: ago(500) }),
    ...running,
  ];
  const world = buildWorld({ ...inputs, shell: { ...shell, threads }, now });
  expect(world.heroes).toHaveLength(MAX_HEROES_PER_PROJECT);
  const ids = world.heroes.map(hero => hero.id);
  expect(ids).toContain('failed-old');
  expect(ids).not.toContain('done-new');
  expect(world.allHeroes.map(hero => hero.id).slice(0, 3)).toEqual(['run-00', 'run-01', 'run-02']);
  expect(world.allHeroes.at(-1)?.id).toBe('done-new');
});

it('uma conversa raiz que falhou e foi dispensada não conta como falha no mundo', () => {
  const now = new Date('2026-12-04T21:00:00Z');
  const failed = { ...base, status: 'failed', latestRunCompletedAt: now.toISOString(), hasActionableProposedPlan: false, pendingRuntimeRequest: null };
  const world = buildWorld({ ...inputs, shell: { ...shell, threads: [{ ...failed, settledAt: now.toISOString() }] }, now });
  expect(world.allHeroes).toEqual([]);
  expect(world.stats.failed).toBe(0);
  expect(buildWorld({ ...inputs, shell: { ...shell, threads: [{ ...failed, settledAt: null }] }, now }).stats.failed).toBe(1);
});
