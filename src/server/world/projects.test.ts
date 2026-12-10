import { expect, it } from 'vitest';
import shellFixture from '../../../docs/fixtures/shell.sample.json';
import type { FactionColor } from '../../shared/types';
import type { T3Shell } from '../t3/api';
import { selectHeroes } from './heroes';
import { assignSlots, buildProjects } from './projects';

const config = { rootFolder: '', hidden: [], slots: {} };
const base = (shellFixture as T3Shell).threads[0];

it('reserves valid saved slots before filling gaps in input order', () => {
  const saved = { b: 0, c: 12, d: 12, e: 13, f: -1, g: 1.5, absent: 1 };
  const slots = assignSlots(['a', 'b', 'c', 'd', 'e', 'f', 'g'], { ...config, slots: saved });
  expect(slots).toEqual({ a: 1, b: 0, c: 12, d: 2, e: 3, f: 4, g: 5 });
  expect(saved).toEqual({ b: 0, c: 12, d: 12, e: 13, f: -1, g: 1.5, absent: 1 });
});

it('allocates at most 13 unique slots, preserving even a late saved project', () => {
  const ids = Array.from({ length: 15 }, (_, i) => `p${i}`);
  const slots = assignSlots(ids, { ...config, slots: { p14: 5 } });
  expect(Object.values(slots).sort((a, b) => a - b)).toEqual(Array.from({ length: 13 }, (_, i) => i));
  expect(slots.p14).toBe(5);
  expect(slots).not.toHaveProperty('p12');
  expect(slots).not.toHaveProperty('p13');
});

it('builds project metrics from roots, history and heroes, and sorts projects and rows', () => {
  const now = new Date('2026-12-04T21:00:00Z');
  const projects = [['zeta', 'Zeta'], ['alpha', 'Alfa'], ['beta', 'Beta'], ['hidden', 'Escondido'], ['archive', 'Arquivado']]
    .map(([id, title]) => ({ id, title, workspaceRoot: `C:/ProjetosExemplo/${id}`, archivedAt: id === 'archive' ? now.toISOString() : null }));
  const roots = Array.from({ length: 25 }, (_, i) => ({
    ...base, id: `root-${i}`, projectId: 'zeta',
    lineage: { parentThreadId: null, relationshipToParent: null },
    status: i === 24 ? 'running' : 'idle', pendingRuntimeRequest: i === 23 ? { id: 'req', kind: 'user_input' } : null,
    hasActionableProposedPlan: false, modelSelection: i === 24 ? { model: 'model', options: [{ id: 'effort', value: 'medium' }] } : null,
    updatedAt: new Date(now.getTime() - (24 - i) * 60_000).toISOString(), settledAt: null,
  }));
  const threads = [...roots, {
    ...roots[0], id: 'child', lineage: { parentThreadId: roots[24].id, relationshipToParent: 'subagent' },
    status: 'failed', latestRunCompletedAt: now.toISOString(),
  }];
  const shell: T3Shell = { schemaVersion: 2, threads, olderSettled: { counts: [{ projectId: 'zeta', count: 2 }] },
    projects: projects.map(project => ({ ...project, defaultModelSelection: { model: 'default' }, scripts: [{ name: 'Testes', command: 'npm test' }, {}] })),
  };
  const heroes = selectHeroes({ threads, details: new Map(), now });
  const result = buildProjects(shell, heroes, { ...config, hidden: ['hidden'], slots: { hidden: 0, archive: 1 } });
  expect(result.map(({ id, slot }) => [id, slot])).toEqual([['alpha', 1], ['beta', 2], ['hidden', null], ['zeta', 0]]);
  expect(result[2]).toMatchObject({ color: 'Blue', missions: 0, level: 1 });
  expect(result[3]).toMatchObject({ missions: 27, level: 4, path: 'C:/ProjetosExemplo/zeta', color: 'Red', running: 1, needsYou: 1, failed: 1,
    totalUnsettledThreads: 25, defaultModelLabel: 'default', scripts: [{ name: 'Testes', command: 'npm test' }],
  });
  expect(result[3].threads.map(thread => thread.id)).toEqual(roots.slice(1).reverse().map(thread => thread.id));
  expect(result[3].threads.slice(0, 2)).toMatchObject([
    { state: 'trabalhando', model: 'model', reasoningLevel: 'medium', activityLabel: 'Pensando', subagentCount: 1 },
    { state: 'esperando_voce', model: '', subagentCount: 0 },
  ]);
});

it('uses a valid faction override and falls back to the slot color for an invalid override', () => {
  const projects = ['valid', 'invalid'].map(id => ({ id, title: id, workspaceRoot: '', archivedAt: null }));
  const result = buildProjects({ schemaVersion: 2, projects, threads: [] }, [], {
    ...config, slots: { valid: 0, invalid: 1 }, colors: { valid: 'Blue', invalid: 'Green' as FactionColor },
  });
  expect(result.map(({ id, color }) => [id, color])).toEqual([['invalid', 'Purple'], ['valid', 'Blue']]);
});

it('lists only roots that were not dismissed, without changing the mission count', () => {
  const now = new Date('2026-12-04T21:00:00Z');
  const project = { id: 'p', title: 'P', workspaceRoot: 'C:/ProjetosExemplo/p', archivedAt: null };
  const root = (id: string, settledAt: string | null) => ({
    ...base, id, projectId: 'p', lineage: { parentThreadId: null, relationshipToParent: null },
    status: 'idle', pendingRuntimeRequest: null, hasActionableProposedPlan: false, settledAt, updatedAt: now.toISOString(),
  });
  const threads = [root('open', null), root('dismissed', now.toISOString())];
  const [result] = buildProjects({ schemaVersion: 2, projects: [project], threads }, [], config);
  expect(result.threads.map(thread => thread.id)).toEqual(['open']);
  expect(result.missions).toBe(2);
});

it('keeps visible projects without a free slot in the output with no color assignment', () => {
  const projects = Array.from({ length: 14 }, (_, i) => ({ id: `p${i}`, title: `P${String(i).padStart(2, '0')}`, workspaceRoot: '', archivedAt: null }));
  const result = buildProjects({ schemaVersion: 2, projects, threads: [] }, [], config);
  expect(result).toHaveLength(14);
  expect(result[13]).toMatchObject({ id: 'p13', slot: null, color: 'Blue' });
});

it('ignora conversas arquivadas nas contagens e nas linhas do prédio', () => {
  const shell = shellFixture as T3Shell;
  const project = shell.projects.find(item => item.archivedAt === null)!;
  const thread = (id: string, archivedAt?: string) => ({ ...base, id, projectId: project.id, settledAt: null, archivedAt, status: 'idle',
    lineage: { parentThreadId: null, relationshipToParent: null } });
  const [view] = buildProjects({ ...shell, projects: [project], threads: [thread('viva'), thread('arquivada', '2026-12-01T00:00:00Z')], olderSettled: undefined }, [], config);
  expect(view).toMatchObject({ missions: 1, totalUnsettledThreads: 1 });
  expect(view.threads.map(row => row.id)).toEqual(['viva']);
});

it('agrupa heróis por projeto e conta os ajudantes de cada conversa', () => {
  const now = new Date('2026-12-04T21:00:00Z');
  const shell = shellFixture as T3Shell;
  const project = shell.projects.find(item => item.archivedAt === null)!;
  const root = { ...base, id: 'raiz', projectId: project.id, status: 'running', settledAt: null, pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, lineage: { parentThreadId: null, relationshipToParent: null } };
  const child = { ...root, id: 'filho', lineage: { parentThreadId: 'raiz', relationshipToParent: 'subagent' } };
  const threads = [root, child, { ...root, id: 'outra', projectId: 'outro-projeto' }];
  const heroes = selectHeroes({ threads, details: new Map(), now });
  const [view] = buildProjects({ ...shell, projects: [project], threads, olderSettled: undefined }, heroes, { ...config, hidden: [] });
  expect(view).toMatchObject({ running: 2 });
  expect(view.threads.find(row => row.id === 'raiz')?.subagentCount).toBe(1);
});
