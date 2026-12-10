import { expect, it, vi } from 'vitest';
import shellFixture from '../../docs/fixtures/shell.sample.json';
import detailFixture from '../../docs/fixtures/thread-detail.sample.json';
import type { ArenaMatch, CampaignRun } from '../shared/types';
import { createPoller, type PollerDeps } from './poller';
import { isProjection, type T3Shell } from './t3/api';
import type { GuarnicaoConfig } from './world/projects';

const rootId = '00000000-0000-4000-8000-000000000001';
const stored = { token: 'fake-token', sessionId: 'fake-session', expiresAt: '2027-01-01T00:00:00Z' };

function setup(extra: Partial<PollerDeps> = {}) {
  const shell: T3Shell = structuredClone(shellFixture);
  const detail = structuredClone(detailFixture);
  if (!isProjection(detail)) throw new Error('Fixture de detalhe inválido.');
  let time = Date.parse('2026-12-04T21:00:00.000Z');
  let config: GuarnicaoConfig = { rootFolder: '', hidden: [], slots: {} };
  const deps = {
    readRuntime: vi.fn<PollerDeps['readRuntime']>(() => ({ origin: 'http://127.0.0.1:3773', environmentId: 'env' })),
    getToken: vi.fn<PollerDeps['getToken']>().mockResolvedValue(stored),
    reissueToken: vi.fn<PollerDeps['reissueToken']>().mockResolvedValue({ ...stored, token: 'renewed' }),
    fetchShell: vi.fn<PollerDeps['fetchShell']>().mockResolvedValue({ ok: true, data: shell }),
    fetchThreadDetail: vi.fn<PollerDeps['fetchThreadDetail']>().mockResolvedValue({ ok: true, data: detail.projection }),
    loadConfig: () => config,
    saveConfig: vi.fn((next: GuarnicaoConfig) => { config = next; }),
    now: () => new Date(time),
  };
  return { deps, shell, poller: createPoller({ ...deps, ...extra }), advance: (ms: number) => { time += ms; } };
}

it('publishes offline when the runtime is absent without requesting a token', async () => {
  const { deps, poller } = setup();
  deps.readRuntime.mockReturnValue(null);
  await poller.tick();
  expect(poller.getWorld().t3.status).toBe('offline');
  expect(deps.getToken).not.toHaveBeenCalled();
});

it.each([true, false])('reissues once after unauthorized (retry succeeds: %s)', async (success) => {
  const { deps, poller, shell } = setup();
  const denied = { ok: false, failure: 'unauthorized', message: '' } as const;
  deps.fetchShell.mockResolvedValueOnce(denied).mockResolvedValueOnce(success ? { ok: true, data: shell } : denied);
  await poller.tick();
  expect(deps.reissueToken).toHaveBeenCalledExactlyOnceWith(stored.token);
  expect(deps.fetchShell).toHaveBeenCalledTimes(2);
  expect(deps.fetchShell).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:3773', 'renewed');
  expect(poller.getWorld().t3.status).toBe(success ? 'ok' : 'sem_permissao');
});

it('retains the latest valid projects and shell on incompatible responses', async () => {
  const { deps, poller, advance, shell } = setup();
  await poller.tick();
  const projects = poller.getWorld().projects;
  expect(projects.length).toBeGreaterThan(0);
  advance(3000);
  deps.fetchShell.mockResolvedValueOnce({ ok: false, failure: 'incompatible', message: '' });
  await poller.tick();
  expect(poller.getWorld()).toMatchObject({ t3: { status: 'incompativel' }, heroes: [],
    projects: projects.map(project => ({ ...project, running: 0, needsYou: 0, failed: 0, overflowHeroes: 0, totalUnsettledThreads: 0, threads: [] })),
  });
  expect(poller.getShell()).toBe(shell);
  advance(1000);
  await poller.tick();
  expect(poller.getWorld().t3.status).toBe('incompativel');
});

it('skips overlapping ticks and throttles the shell', async () => {
  const { deps, poller, advance } = setup();
  const first = poller.tick();
  await poller.tick();
  await first;
  await poller.tick();
  expect(deps.fetchShell).toHaveBeenCalledTimes(1);
  expect(deps.fetchThreadDetail).toHaveBeenCalledTimes(1);
  advance(3000);
  await poller.tick();
  expect(deps.fetchShell).toHaveBeenCalledTimes(2);
});

it('uses active thread detail to update hero activity', async () => {
  const { deps, poller } = setup();
  await poller.tick();
  expect(deps.fetchThreadDetail).toHaveBeenCalledWith('http://127.0.0.1:3773', stored.token, rootId);
  expect(poller.getWorld().heroes).toContainEqual(expect.objectContaining({ id: rootId, activity: 'testando' }));
});

it('rotates active detail without rereading an id in the next three seconds', async () => {
  const { deps, poller, shell, advance } = setup();
  const child = shell.threads[1];
  child.status = 'running';
  child.updatedAt = '2026-12-04T20:59:59Z';
  await poller.tick();
  advance(1000);
  await poller.tick();
  advance(1000);
  await poller.tick();
  expect(deps.fetchThreadDetail.mock.calls.map(call => call[2]).sort()).toEqual([rootId, child.id].sort());
});

it('notifies on meaningful changes only and supports unsubscribe', async () => {
  const { deps, poller, advance } = setup();
  const listener = vi.fn();
  const unsubscribe = poller.onChange(listener);
  await poller.tick();
  advance(1000);
  await poller.tick();
  expect(listener).toHaveBeenCalledTimes(1);
  deps.readRuntime.mockReturnValue(null);
  await poller.tick();
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
  deps.readRuntime.mockReturnValue({ origin: 'http://127.0.0.1:3773', environmentId: 'env' });
  advance(3000);
  await poller.tick();
  expect(poller.getWorld().t3.status).toBe('ok');
  expect(listener).toHaveBeenCalledTimes(2);
});

it('persists new slots matching the map without rewriting unchanged slots', async () => {
  const { deps, poller, advance } = setup();
  await poller.tick();
  const projects = poller.getWorld().projects;
  expect(projects).toHaveLength(9);
  expect(deps.saveConfig).toHaveBeenCalledWith({
    rootFolder: '', hidden: [], slots: Object.fromEntries(projects.map(project => [project.id, project.slot])),
  });
  advance(1000);
  await poller.tick();
  expect(deps.saveConfig).toHaveBeenCalledTimes(1);
});

it('refreshes immediately without waiting for the interval, unless shell refresh is disabled', async () => {
  const { deps, poller } = setup();
  await poller.tick();
  await poller.refresh(false);
  expect(deps.fetchShell).toHaveBeenCalledTimes(1);
  await poller.refresh();
  expect(deps.fetchShell).toHaveBeenCalledTimes(2);
});

it('coalesces refreshes during a busy tick and retains a forced shell refresh', async () => {
  const { deps, poller } = setup();
  let release!: (value: typeof stored) => void;
  deps.getToken.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const first = poller.tick();
  const queued = poller.refresh(true);
  const alsoQueued = poller.refresh(false);
  release(stored);
  await Promise.all([first, queued, alsoQueued]);
  expect(deps.fetchShell).toHaveBeenCalledTimes(2);
});

it('clears all project counters while keeping buildings offline', async () => {
  const { deps, poller } = setup();
  await poller.tick();
  const projects = poller.getWorld().projects;
  expect(projects.some(project => project.running > 0)).toBe(true);
  deps.readRuntime.mockReturnValue(null);
  await poller.tick();
  expect(poller.getWorld()).toMatchObject({ t3: { status: 'offline' }, heroes: [], allHeroes: [],
    projects: projects.map(project => ({ ...project, running: 0, needsYou: 0, failed: 0, overflowHeroes: 0, totalUnsettledThreads: 0, threads: [] })),
  });
});

it.each([['offline', 'offline'], ['incompatible', 'incompativel']] as const)(
  'reports the actual shell failure after renewing the token: %s', async (failure, status) => {
    const { deps, poller } = setup();
    deps.fetchShell.mockResolvedValueOnce({ ok: false, failure: 'unauthorized', message: '' })
      .mockResolvedValueOnce({ ok: false, failure, message: '' });
    await poller.tick();
    expect(deps.reissueToken).toHaveBeenCalledTimes(1);
    expect(poller.getWorld().t3.status).toBe(status);
  },
);

it('retries unauthorized thread details once with the renewed token', async () => {
  const { deps, poller } = setup();
  deps.fetchThreadDetail.mockResolvedValueOnce({ ok: false, failure: 'unauthorized', message: '' });
  await poller.tick();
  expect(deps.reissueToken).toHaveBeenCalledExactlyOnceWith(stored.token);
  expect(deps.fetchThreadDetail).toHaveBeenCalledTimes(2);
  expect(deps.fetchThreadDetail).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:3773', 'renewed', rootId);
  expect(poller.getWorld().heroes).toContainEqual(expect.objectContaining({ id: rootId, activity: 'testando' }));
});

it('preserves saved hidden slots unless a visible project occupies them', async () => {
  const { deps, poller, shell } = setup();
  const [kept, replaced, visible] = shell.projects;
  const config = deps.loadConfig();
  config.hidden = [kept.id, replaced.id];
  config.slots = { [kept.id]: shell.projects.length - 1, [replaced.id]: 0, [visible.id]: 0 };
  await poller.tick();
  expect(deps.loadConfig().slots[kept.id]).toBe(shell.projects.length - 1);
  expect(deps.loadConfig().slots[replaced.id]).toBeUndefined();
  expect(deps.loadConfig().slots[visible.id]).toBe(0);
});

it('keeps earned gold during follow-ups and offline, then resets the next local day', async () => {
  const { deps, poller, shell, advance } = setup();
  const root = shell.threads[0];
  root.status = 'completed';
  root.latestRunCompletedAt = deps.now().toISOString();
  await poller.tick();
  const gold = poller.getWorld().stats.goldToday;
  expect(gold).toBeGreaterThan(0);
  root.status = 'running';
  await poller.refresh();
  expect(poller.getWorld().stats.goldToday).toBe(gold);
  deps.readRuntime.mockReturnValue(null);
  await poller.refresh();
  expect(poller.getWorld().stats.goldToday).toBe(gold);
  advance(24 * 60 * 60 * 1000);
  await poller.refresh();
  expect(poller.getWorld().stats.goldToday).toBe(0);
});

it('uses a fresh world clock after the HTTP reads', async () => {
  const { deps, poller, shell, advance } = setup();
  deps.fetchShell.mockImplementationOnce(async () => {
    advance(500);
    return { ok: true, data: shell };
  });
  await poller.tick();
  expect(poller.getWorld().generatedAt).toBe(deps.now().toISOString());
});

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

it('publica o mapa sem esperar um hook de shell lento', async () => {
  const hook = deferred();
  const onShell = vi.fn(() => hook.promise);
  const { poller } = setup({ onShell });
  await poller.refresh(false);
  expect(poller.getWorld().t3.status).toBe('ok');
  expect(poller.getWorld().heroes.length).toBeGreaterThan(0);
  expect(onShell).toHaveBeenCalledOnce();
  hook.release();
  await poller.tick();
});

it('refresh(true) pedido durante um hook lento não é perdido e o shell novo entra na fila do hook', async () => {
  const hook = deferred();
  const onShell = vi.fn().mockReturnValueOnce(hook.promise).mockResolvedValue(undefined);
  const { deps, poller } = setup({ onShell });
  await poller.refresh(false);
  expect(deps.fetchShell).toHaveBeenCalledTimes(1);
  await poller.refresh(true);
  expect(deps.fetchShell).toHaveBeenCalledTimes(2);
  expect(onShell).toHaveBeenCalledOnce();
  hook.release();
  await poller.tick();
  expect(onShell).toHaveBeenCalledTimes(2);
});

it('shells que chegam durante um hook lento são coalescidos no mais recente', async () => {
  const hook = deferred();
  const onShell = vi.fn().mockReturnValueOnce(hook.promise).mockResolvedValue(undefined);
  const { poller } = setup({ onShell });
  await poller.refresh(false);
  await poller.refresh(true);
  await poller.refresh(true);
  await poller.refresh(true);
  hook.release();
  await poller.tick();
  expect(onShell).toHaveBeenCalledTimes(2);
});

it('um refresh pedido de dentro do hook não dispara outra leitura do shell nem reentra', async () => {
  let poller!: ReturnType<typeof setup>['poller'];
  const onShell = vi.fn(async () => { await poller.refresh(true); });
  const setupResult = setup({ onShell });
  poller = setupResult.poller;
  await poller.tick();
  expect(setupResult.deps.fetchShell).toHaveBeenCalledTimes(1);
  expect(onShell).toHaveBeenCalledOnce();
});

it('quando o hook muda as campanhas, o mapa é publicado de novo sem buscar o shell outra vez', async () => {
  let campaigns: CampaignRun[] = [];
  const onShell = vi.fn(async () => { campaigns = [{ id: 'c1' } as CampaignRun]; });
  const { deps, poller } = setup({ onShell, getCampaigns: () => campaigns });
  await poller.tick();
  expect(poller.getWorld().campaigns).toEqual([{ id: 'c1' }]);
  expect(deps.fetchShell).toHaveBeenCalledTimes(1);
});

it('publica os duelos da Arena no mapa, inclusive quando o hook os muda e quando o T3 Code está fechado', async () => {
  let arenas: ArenaMatch[] = [];
  const onShell = vi.fn(async () => { arenas = [{ id: 'a1' } as ArenaMatch]; });
  const { deps, poller } = setup({ onShell, getArenas: () => arenas });
  await poller.tick();
  expect(poller.getWorld().arenas).toEqual([{ id: 'a1' }]);
  expect(deps.fetchShell).toHaveBeenCalledTimes(1);
  deps.readRuntime.mockReturnValue(null);
  await poller.tick();
  expect(poller.getWorld()).toMatchObject({ t3: { status: 'offline' }, arenas: [{ id: 'a1' }] });
});

it('sem fonte de duelos o mapa traz a lista vazia, e uma fonte que falha mantém a última lista', async () => {
  const { poller } = setup();
  await poller.tick();
  expect(poller.getWorld().arenas).toEqual([]);
  let broken = false;
  const flaky = setup({ getArenas: () => { if (broken) throw new Error('falha'); return [{ id: 'a2' } as ArenaMatch]; } });
  await flaky.poller.tick();
  broken = true;
  flaky.advance(5_000);
  await flaky.poller.tick();
  expect(flaky.poller.getWorld().arenas).toEqual([{ id: 'a2' }]);
});

it.each([[true, 2], [undefined, 1]])('um hook que devolve %s resulta em %i leituras do mapa e uma só do shell', async (result, polls) => {
  const onShell = vi.fn(async () => result);
  const { deps, poller } = setup({ onShell });
  await poller.tick();
  expect(deps.getToken).toHaveBeenCalledTimes(polls);
  expect(deps.fetchShell).toHaveBeenCalledTimes(1);
});

it('uma falha no hook não impede o mapa nem o próximo hook', async () => {
  const onShell = vi.fn().mockRejectedValueOnce(new Error('falha simulada')).mockResolvedValue(undefined);
  const { poller, advance } = setup({ onShell });
  await poller.tick();
  expect(poller.getWorld().t3.status).toBe('ok');
  advance(3000);
  await poller.tick();
  expect(onShell).toHaveBeenCalledTimes(2);
});

it('ao falhar, zera também as conversas e a contagem de pendentes dos prédios', async () => {
  const { deps, poller } = setup();
  await poller.tick();
  expect(poller.getWorld().projects.some(project => project.totalUnsettledThreads > 0 && project.threads.length > 0)).toBe(true);
  deps.readRuntime.mockReturnValue(null);
  await poller.tick();
  expect(poller.getWorld().projects.every(project => project.totalUnsettledThreads === 0 && project.threads.length === 0)).toBe(true);
});
