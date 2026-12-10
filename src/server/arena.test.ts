import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArenaCompetitor, ArenaMatch } from '../shared/types';
import { ArenaError, createArenaEngine, fileArenaStore, makeArenaBranch, type ArenaStore, type StartArenaInput } from './arena';
import { arenasNeedBackground } from './background';
import type { RunGit } from './delivery';
import { safeGitRef } from './security';
import type { T3Projection, T3Response, T3Shell, T3Thread } from './t3/api';
import type { T3Result } from './t3/cli';
import type { T3Command } from './t3/commands';
import type { ModelCatalog } from './t3/models';

const ID = '12345678-aaaa-4bbb-8ccc-dddddddddddd';
const project = { id: 'projeto', title: 'Projeto', workspaceRoot: 'C:/projeto', archivedAt: null };
const catalog: ModelCatalog = new Map([
  ['pi', new Map([['teste', { label: 'Teste', reasoning: { id: 'thought_level', default: null, options: [{ id: 'alto', label: 'Alto' }] } }]])],
  ['claudeAgent', new Map([['opus', { label: 'Claude Opus' }]])],
  ['antigravity', new Map([['gemini', { label: 'Gemini' }]])],
]);
const duel: StartArenaInput['competitors'] = [{ provider: 'pi', model: 'teste', reasoning: 'alto' }, { provider: 'claudeAgent', model: 'opus' }];
const trio: StartArenaInput['competitors'] = [...duel, { provider: 'antigravity', model: 'gemini' }];
const hash = 'a'.repeat(40);
const ok = (stdout = '', code = 0) => ({ code, stdout, stderr: '' });

let time: number;
let shell: T3Shell;
const stamp = (offset = 0) => new Date(time + offset).toISOString();
const branchOf = (slot: string) => makeArenaBranch('Meu duelo', ID, slot as ArenaCompetitor['slot']);
const worktreeOf = (slot: string) => `C:/arena-${slot.toLowerCase()}`;

function thread(id: string, patch: Partial<T3Thread> = {}): T3Thread {
  return {
    id, projectId: project.id, title: id, providerInstanceId: 'pi', modelSelection: null,
    lineage: { parentThreadId: null, relationshipToParent: null }, status: 'running', pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, lastErrorClass: null, latestRunStartedAt: stamp(), latestRunCompletedAt: null,
    settledAt: null, createdAt: stamp(), updatedAt: stamp(), ...patch,
  };
}
/** Conversa de um competidor: a pasta e o ramo isolados que o T3 Code informa no shell. */
const member = (id: string, slot: string, patch: Partial<T3Thread> = {}) =>
  thread(id, { branch: branchOf(slot), worktreePath: worktreeOf(slot), ...patch });
const done = (id: string, slot: string, patch: Partial<T3Thread> = {}) =>
  member(id, slot, { status: 'completed', latestRunCompletedAt: stamp(), ...patch });

function projection(text = 'Resumo do competidor', used = 1234): T3Projection {
  return {
    messages: [], subagents: [], providerTurns: [{ ordinal: 1, tokenUsage: { usedTokens: used, maxTokens: 200_000 } }],
    turnItems: [
      { id: 'antiga', ordinal: 1, type: 'assistant_message', status: 'completed', text: 'Resposta antiga' },
      { id: 'resposta', ordinal: 3, type: 'assistant_message', status: 'completed', text },
      { id: 'tipos', ordinal: 2, type: 'command_execution', status: 'completed', input: 'npm run typecheck', exitCode: 0 },
    ],
  };
}

type GitHook = (cwd: string, args: string[], input?: string) => { code: number; stdout: string; stderr: string } | undefined;
function fakeGit(hook?: GitHook) {
  const calls: { cwd: string; args: string[]; input?: string }[] = [];
  const runGit = vi.fn<RunGit>(async (cwd, args, input) => {
    calls.push({ cwd, args, input });
    const custom = hook?.(cwd, args, input);
    if (custom) return custom;
    const key = args.join(' ');
    if (key === 'rev-parse --abbrev-ref HEAD') {
      return ok(cwd === project.workspaceRoot ? 'main\n' : `${branchOf(cwd.slice(-1).toUpperCase())}\n`);
    }
    if (args[0] === 'merge-base') return ok(`${hash}\n`);
    if (args[0] === 'diff' && args.includes('--numstat')) return ok('3\t1\tsrc/a.ts\0' + '2\t0\tsrc/b.ts\0');
    return ok();
  });
  return { runGit, calls };
}

function setup(hook?: GitHook) {
  let matches: ArenaMatch[] = [];
  let serial = 0;
  const saveSpy = vi.fn((next: ArenaMatch[]) => { matches = structuredClone(next); });
  const store: ArenaStore = { load: () => structuredClone(matches), save: saveSpy };
  const runT3 = vi.fn(async (_args: string[], _stdin?: string): Promise<T3Result> => ({
    code: 0, stdout: JSON.stringify({ threadId: `t${++serial}` }), stderr: '',
  }));
  const fetchDetail = vi.fn(async (_id: string): Promise<T3Response<T3Projection>> => ({ ok: true, data: projection() }));
  const sendCommand = vi.fn(async (_command: T3Command) => ({ ok: true }));
  const refresh = vi.fn<() => Promise<void>>(async () => {});
  const markDeliverySettled = vi.fn(() => 1);
  const git = fakeGit(hook);
  const fetchModels = vi.fn(async (): Promise<ModelCatalog | null> => catalog);
  const engine = createArenaEngine({
    store, getRunT3: () => runT3, fetchDetail, sendCommand, refresh, now: () => new Date(time), getShell: () => shell,
    fetchModels, runGit: git.runGit, markDeliverySettled, newId: () => ID,
  });
  const input = (patch: Partial<StartArenaInput> = {}): StartArenaInput => ({
    projectId: project.id, title: 'Meu duelo', goal: 'Faça a tela de login', baseRef: 'main', competitors: duel, ...patch,
  });
  const start = (patch: Partial<StartArenaInput> = {}) => engine.startArena(input(patch));
  const arena = () => engine.list()[0];
  const slot = (letter: string) => arena().competitors.find(competitor => competitor.slot === letter)!;
  /** Duelo com todos os competidores concluídos (pronto para comparar). */
  async function ready(competitors = duel) {
    await start({ competitors });
    time += 60_000;
    shell = { ...shell, threads: competitors.map((_, index) => done(`t${index + 1}`, 'ABC'[index])) };
    await engine.onShellUpdate(shell);
    return arena();
  }
  return { engine, store, saveSpy, runT3, fetchDetail, sendCommand, refresh, markDeliverySettled, git, fetchModels, input, start, arena, slot, ready };
}

beforeEach(() => {
  time = Date.parse('2026-12-06T12:00:00.000Z');
  shell = { schemaVersion: 2, projects: [project], threads: [] };
});

describe('abertura do duelo', () => {
  it('cria dois ramos isolados distintos com o objetivo só no stdin', async () => {
    const { start, runT3, arena, refresh } = setup();
    const created = await start();
    expect(runT3).toHaveBeenCalledTimes(2);
    expect(runT3).toHaveBeenNthCalledWith(1, ['thread', 'start', 'projeto', '-', '--json', '--title', 'Meu duelo — Arena A',
      '--worktree', 'main', '--branch', 'arena/meu-duelo-12345678-a', '--provider', 'pi', '--model', 'teste', '--option', 'thought_level=alto'],
    'Faça a tela de login');
    expect(runT3).toHaveBeenNthCalledWith(2, ['thread', 'start', 'projeto', '-', '--json', '--title', 'Meu duelo — Arena B',
      '--worktree', 'main', '--branch', 'arena/meu-duelo-12345678-b', '--provider', 'claudeAgent', '--model', 'opus'],
    'Faça a tela de login');
    expect(runT3.mock.calls.flatMap(([args]) => args)).not.toContain('Faça a tela de login');
    expect(created).toMatchObject({ id: ID, projectId: 'projeto', projectTitle: 'Projeto', title: 'Meu duelo', baseRef: 'main',
      status: 'rodando', winnerSlot: null, createdAt: stamp() });
    expect(created.competitors.map(({ slot, label, threadId, branch, status, startedAt }) => ({ slot, label, threadId, branch, status, startedAt })))
      .toEqual([
        { slot: 'A', label: 'Teste (alto)', threadId: 't1', branch: 'arena/meu-duelo-12345678-a', status: 'rodando', startedAt: stamp() },
        { slot: 'B', label: 'Claude Opus', threadId: 't2', branch: 'arena/meu-duelo-12345678-b', status: 'rodando', startedAt: stamp() },
      ]);
    expect(created.competitors[0]).toMatchObject({ provider: 'pi', model: 'teste', reasoning: 'alto', worktreePath: null, summary: '', trust: null });
    expect(created.competitors[1]).not.toHaveProperty('reasoning');
    expect(arena()).toEqual(created);
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it('aceita três competidores com ramos -a, -b e -c válidos', async () => {
    const { start, runT3 } = setup();
    const created = await start({ competitors: trio, title: 'Ação rápida: ÚLTIMO teste!!' });
    expect(created.competitors.map(competitor => competitor.branch)).toEqual([
      'arena/acao-rapida-ultimo-teste-12345678-a', 'arena/acao-rapida-ultimo-teste-12345678-b', 'arena/acao-rapida-ultimo-teste-12345678-c',
    ]);
    for (const { branch } of created.competitors) expect(safeGitRef(branch!)).toBe(true);
    expect(runT3).toHaveBeenCalledTimes(3);
    expect(created.competitors.map(competitor => competitor.threadId)).toEqual(['t1', 't2', 't3']);
  });

  it('gera ramos válidos mesmo com título só de símbolos ou muito longo', () => {
    expect(makeArenaBranch('???', ID, 'A')).toBe('arena/duelo-12345678-a');
    const long = makeArenaBranch('x'.repeat(120), ID, 'C');
    expect(long).toBe(`arena/${'x'.repeat(40)}-12345678-c`);
    expect(safeGitRef(long)).toBe(true);
  });

  it('valida tudo antes de qualquer processo ou gravação', async () => {
    const { start, runT3, saveSpy, fetchModels } = setup();
    const invalid: [string, Partial<StartArenaInput>, number][] = [
      ['projeto inexistente', { projectId: 'outro' }, 400],
      ['título vazio', { title: '   ' }, 400],
      ['título com quebra de linha', { title: 'a\nb' }, 400],
      ['título que começa com -', { title: '-x' }, 400],
      ['título longo demais', { title: 'x'.repeat(121) }, 400],
      ['objetivo vazio', { goal: '  ' }, 400],
      ['objetivo longo demais', { goal: 'x'.repeat(20_001) }, 400],
      ['base vazia', { baseRef: '' }, 400],
      ['base com ..', { baseRef: '../main' }, 400],
      ['base que começa com -', { baseRef: '--force' }, 400],
      ['um competidor', { competitors: [duel[0]] }, 400],
      ['quatro competidores', { competitors: [...trio, duel[1]] }, 400],
      ['modelo fora do catálogo', { competitors: [duel[0], { provider: 'claudeAgent', model: 'inexistente' }] }, 400],
      ['provedor fora do catálogo', { competitors: [duel[0], { provider: 'outro', model: 'opus' }] }, 400],
      ['raciocínio inexistente', { competitors: [{ ...duel[0], reasoning: 'extremo' }, duel[1]] }, 400],
      ['raciocínio num modelo sem descritor', { competitors: [duel[0], { ...duel[1], reasoning: 'alto' }] }, 400],
      ['modelo começando com -', { competitors: [duel[0], { provider: 'pi', model: '-teste' }] }, 400],
    ];
    for (const [name, patch, status] of invalid) {
      await expect(start(patch), name).rejects.toMatchObject({ name: 'Error', status });
    }
    await expect(start({ projectId: 'outro' })).rejects.toBeInstanceOf(ArenaError);
    shell = { ...shell, projects: [{ ...project, archivedAt: '2026-01-01T00:00:00.000Z' }] };
    await expect(start()).rejects.toMatchObject({ status: 400 });
    expect(fetchModels).toHaveBeenCalled();
    expect(runT3).not.toHaveBeenCalled();
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('recusa quando o catálogo ou o comando do T3 Code não estão disponíveis', async () => {
    const offline = setup();
    offline.fetchModels.mockResolvedValue(null);
    await expect(offline.start()).rejects.toMatchObject({ status: 502 });
    const noCli = createArenaEngine({
      store: setup().store, getRunT3: () => null, fetchDetail: async () => ({ ok: false, failure: 'other', message: '' }),
      sendCommand: async () => ({ ok: true }), refresh: () => {}, now: () => new Date(time), getShell: () => shell,
      fetchModels: async () => catalog, runGit: setup().git.runGit,
    });
    await expect(noCli.startArena(setup().input())).rejects.toMatchObject({ status: 503 });
    expect(offline.runT3).not.toHaveBeenCalled();
  });

  it('erro parcial: o competidor que falhou fica falhou e o já criado continua registrado', async () => {
    const { start, runT3, arena } = setup();
    runT3.mockResolvedValueOnce({ code: 0, stdout: JSON.stringify({ threadId: 't1' }), stderr: '' })
      .mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Error: sem espaço em disco\n' });
    const created = await start();
    expect(created.status).toBe('rodando');
    expect(created.competitors[0]).toMatchObject({ status: 'rodando', threadId: 't1', branch: branchOf('A') });
    expect(created.competitors[1]).toMatchObject({ status: 'falhou', threadId: null, branch: null, completedAt: stamp() });
    expect(created.competitors[1].lastError).toContain('sem espaço em disco');
    expect(arena()).toEqual(created);
  });

  it('falha total: a arena vira cancelada com o motivo nos competidores', async () => {
    const { start, runT3, arena } = setup();
    runT3.mockResolvedValue({ code: 1, stdout: '', stderr: 'Error: recusado\n' });
    const created = await start({ competitors: trio });
    expect(created.status).toBe('cancelada');
    expect(created.competitors.every(competitor => competitor.status === 'falhou' && competitor.lastError?.includes('recusado'))).toBe(true);
    expect(arena().status).toBe('cancelada');
    runT3.mockResolvedValue({ code: 0, stdout: '{}', stderr: '' });
    expect((await start()).competitors[0]).toMatchObject({ status: 'falhou', lastError: expect.stringContaining('não informou a conversa') });
  });

  it('um comando que lança erro vira falha do competidor, sem derrubar o duelo', async () => {
    const { start, runT3 } = setup();
    runT3.mockResolvedValueOnce({ code: 0, stdout: JSON.stringify({ threadId: 't1' }), stderr: '' }).mockRejectedValueOnce(new Error('boom'));
    const created = await start();
    expect(created.competitors.map(competitor => competitor.status)).toEqual(['rodando', 'falhou']);
    expect(created.competitors[1].lastError).toBe('Não foi possível abrir este competidor no T3 Code.');
  });

  it('grava o duelo antes de abrir cada conversa e o estado gravado é recuperável no próximo boot', async () => {
    const { start, runT3, store, engine } = setup();
    const snapshots: ArenaMatch[][] = [];
    runT3.mockImplementationOnce(async () => { snapshots.push(store.load()); return { code: 0, stdout: JSON.stringify({ threadId: 't1' }), stderr: '' }; });
    runT3.mockImplementationOnce(async () => { snapshots.push(store.load()); return new Promise<T3Result>(() => {}); });
    void start();
    await vi.waitFor(() => expect(snapshots).toHaveLength(2));
    // Antes da 1ª abertura: tudo pendente, só o A com horário de início. Antes da 2ª: A criado, B em abertura.
    expect(snapshots[0][0].competitors.map(competitor => [competitor.status, competitor.threadId, competitor.branch])).toEqual([
      ['pendente', null, branchOf('A')], ['pendente', null, branchOf('B')]]);
    expect(snapshots[0][0].competitors[0].startedAt).toBe(stamp());
    expect(snapshots[1][0].competitors.map(competitor => [competitor.status, competitor.threadId])).toEqual([['rodando', 't1'], ['pendente', null]]);
    expect(engine.list()).toHaveLength(1);

    // O servidor caiu durante a abertura do B: um novo motor lê o estado gravado.
    const reborn = setup();
    reborn.store.save(snapshots[1]);
    // A conversa do B foi criada pelo T3 Code mesmo depois da queda: é adotada pelo ramo.
    time += 5_000;
    shell = { ...shell, threads: [member('t1', 'A'), member('t-do-b', 'B')] };
    await reborn.engine.onShellUpdate(shell);
    expect(reborn.arena().competitors.map(competitor => [competitor.status, competitor.threadId])).toEqual([['rodando', 't1'], ['rodando', 't-do-b']]);
  });

  it('abertura interrompida sem conversa correspondente: espera a carência e depois marca falha', async () => {
    const { store, engine, arena } = setup();
    const base = (await setup().start()) as ArenaMatch;
    const pending: ArenaMatch = { ...base, competitors: [
      { ...base.competitors[0], status: 'pendente', threadId: null },
      { ...base.competitors[1], status: 'pendente', threadId: null, startedAt: null },
    ] };
    store.save([pending]);
    await engine.onShellUpdate(shell);
    // O B nunca chegou a ser aberto: falha imediata; o A ainda dentro da carência.
    expect(arena().competitors[0]).toMatchObject({ status: 'pendente', threadId: null });
    expect(arena().competitors[1]).toMatchObject({ status: 'falhou', branch: null, lastError: expect.stringContaining('antes de começar') });
    expect(arena().status).toBe('rodando');
    time += 61_000;
    await engine.onShellUpdate(shell);
    expect(arena().competitors[0]).toMatchObject({ status: 'falhou', branch: null, lastError: expect.stringContaining('antes da confirmação') });
    expect(arena().status).toBe('pronta_comparacao');
  });

  it('não acompanha um duelo enquanto a abertura dele ainda está em andamento', async () => {
    const { start, runT3, engine, arena } = setup();
    let release: (value: T3Result) => void = () => {};
    runT3.mockImplementationOnce(() => new Promise<T3Result>(resolve => { release = resolve; }));
    const starting = start();
    await vi.waitFor(() => expect(arena()?.competitors[0].status).toBe('pendente'));
    time += 120_000;
    await engine.onShellUpdate(shell); // sem trava, o A seria dado como falho por abertura interrompida
    expect(arena().competitors[0].status).toBe('pendente');
    release({ code: 0, stdout: JSON.stringify({ threadId: 't1' }), stderr: '' });
    expect((await starting).competitors[0].status).toBe('rodando');
  });
});

describe('persistência em arquivo', () => {
  const sample = (id: string, status: ArenaMatch['status'], createdAt: string): ArenaMatch => ({
    id, projectId: 'p', projectTitle: 'P', title: id, goal: 'g', baseRef: 'main', status, winnerSlot: null, competitors: [],
    createdAt, updatedAt: createdAt,
  });
  function tempFile() {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codecraft-test-'));
    return { dir, file: path.join(dir, 'data', 'arenas.json') };
  }

  it('grava de forma atômica e relê o que gravou', () => {
    const { dir, file } = tempFile();
    try {
      const store = fileArenaStore(file);
      expect(store.load()).toEqual([]);
      store.save([sample('a', 'rodando', '2026-12-01T00:00:00Z')]);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ arenas: [{ id: 'a' }] });
      expect(store.load().map(match => match.id)).toEqual(['a']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('tolera JSON corrompido, formato inesperado e itens inválidos', () => {
    const { dir, file } = tempFile();
    try {
      const store = fileArenaStore(file);
      store.save([]);
      for (const text of ['{oops', 'null', '"texto"', '{"arenas": 3}', '']) {
        writeFileSync(file, text);
        expect(store.load()).toEqual([]);
      }
      writeFileSync(file, JSON.stringify({ arenas: [null, 7, { id: 'sem-estado' }, { id: 'x', createdAt: 'a', status: 'inventado', competitors: [] },
        sample('bom', 'encerrada', '2026-12-01T00:00:00Z')] }));
      expect(store.load().map(match => match.id)).toEqual(['bom']);
      // Depois de corrompido, o motor continua gravando normalmente.
      store.save([sample('novo', 'rodando', '2026-12-02T00:00:00Z')]);
      expect(store.load().map(match => match.id)).toEqual(['novo']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('limita a 30 duelos preservando os ativos, mesmo os mais antigos', () => {
    const { dir, file } = tempFile();
    try {
      const store = fileArenaStore(file);
      const old = sample('ativa-antiga', 'rodando', '2020-01-01T00:00:00Z');
      const waiting = sample('pronta-antiga', 'pronta_comparacao', '2020-01-02T00:00:00Z');
      const finished = Array.from({ length: 40 }, (_, index) => sample(`fim-${index}`, index % 2 ? 'encerrada' : 'cancelada',
        `2026-12-${String(index + 1).padStart(2, '0')}T00:00:00Z`));
      store.save([old, ...finished, waiting]);
      const kept = store.load();
      expect(kept).toHaveLength(30);
      expect(kept.map(match => match.id)).toEqual(expect.arrayContaining(['ativa-antiga', 'pronta-antiga']));
      // Os 28 restantes são os encerrados mais recentes.
      expect(kept.filter(match => match.id.startsWith('fim-')).map(match => match.id).sort())
        .toEqual(finished.slice(-28).map(match => match.id).sort());
      const many = Array.from({ length: 35 }, (_, index) => sample(`ativa-${index}`, 'rodando', `2026-11-${String(index + 1).padStart(2, '0')}T00:00:00Z`));
      store.save(many);
      expect(store.load()).toHaveLength(35);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('acompanhamento em segundo plano', () => {
  it('evolui os status até pronta_comparacao, incluindo espera pelo usuário e métricas', async () => {
    const { start, engine, slot, arena, runT3, saveSpy, git } = setup();
    await start();
    saveSpy.mockClear();
    shell = { ...shell, threads: [member('t1', 'A'), member('t2', 'B')] };
    await engine.onShellUpdate(shell);
    // Nada mudou além das pastas isoladas que o T3 Code informou.
    expect(slot('A')).toMatchObject({ status: 'rodando', worktreePath: worktreeOf('A') });
    expect(slot('B')).toMatchObject({ status: 'rodando', worktreePath: worktreeOf('B') });
    saveSpy.mockClear();
    await engine.onShellUpdate(shell);
    expect(saveSpy).not.toHaveBeenCalled();

    shell = { ...shell, threads: [member('t1', 'A', { pendingRuntimeRequest: { id: 'r1', kind: 'user_input' } }), member('t2', 'B')] };
    await engine.onShellUpdate(shell);
    expect(slot('A').status).toBe('esperando_voce');
    shell = { ...shell, threads: [member('t1', 'A'), member('t2', 'B')] };
    await engine.onShellUpdate(shell);
    expect(slot('A').status).toBe('rodando');

    time += 90_000;
    shell = { ...shell, threads: [done('t1', 'A'), member('t2', 'B')] };
    await engine.onShellUpdate(shell);
    expect(slot('A')).toMatchObject({
      status: 'concluido', summary: 'Resumo do competidor', tokensUsed: 1234, durationMs: 90_000, completedAt: stamp(),
      changedFiles: 2, addedLines: 5, removedLines: 1, trust: 'verde',
    });
    expect(slot('B').status).toBe('rodando');
    expect(arena().status).toBe('rodando');

    time += 30_000;
    shell = { ...shell, threads: [done('t1', 'A'), done('t2', 'B')] };
    await engine.onShellUpdate(shell);
    expect(slot('B')).toMatchObject({ status: 'concluido', durationMs: 120_000, changedFiles: 2 });
    expect(arena().status).toBe('pronta_comparacao');
    expect(runT3).toHaveBeenCalledTimes(2);
    // As métricas foram pedidas ao Git só no diretório das pastas isoladas, nunca no projeto principal.
    expect(git.calls.filter(call => call.args.includes('--numstat')).map(call => call.cwd)).toEqual([worktreeOf('A'), worktreeOf('B')]);
  });

  it('marca falha quando o T3 Code informa falha ou interrupção, com o motivo', async () => {
    const { start, engine, slot, arena } = setup();
    await start();
    shell = { ...shell, threads: [member('t1', 'A', { status: 'failed', lastError: 'Limite de uso atingido', latestRunCompletedAt: stamp(30_000) }),
      member('t2', 'B', { status: 'interrupted' })] };
    await engine.onShellUpdate(shell);
    expect(slot('A')).toMatchObject({ status: 'falhou', lastError: 'Limite de uso atingido', completedAt: stamp(30_000), durationMs: 30_000 });
    expect(slot('B')).toMatchObject({ status: 'falhou', lastError: expect.stringContaining('falhou ou foi interrompida') });
    expect(arena().status).toBe('pronta_comparacao');
  });

  it('não reinspeciona nem relê competidor já concluído a cada ciclo', async () => {
    const { start, engine, fetchDetail, git } = setup();
    await start();
    shell = { ...shell, threads: [done('t1', 'A'), member('t2', 'B')] };
    await engine.onShellUpdate(shell);
    const details = fetchDetail.mock.calls.length;
    const gitCalls = git.runGit.mock.calls.length;
    expect(details).toBe(1);
    for (let tick = 0; tick < 3; tick++) await engine.onShellUpdate(shell);
    expect(fetchDetail).toHaveBeenCalledTimes(details);
    expect(git.runGit).toHaveBeenCalledTimes(gitCalls);
  });

  it('conversa que sumiu do shell não trava o duelo: o detalhe diz como terminou', async () => {
    const { start, engine, slot, arena, fetchDetail } = setup();
    await start();
    time += 45_000;
    shell = { ...shell, threads: [done('t1', 'A')] };
    fetchDetail.mockImplementation(async (id): Promise<T3Response<T3Projection>> => id === 't2' ? { ok: true, data: {
      ...projection('Resumo do B', 777), thread: { id: 't2', status: 'completed', updatedAt: stamp(), worktreePath: worktreeOf('B'), branch: branchOf('B') },
    } } : { ok: true, data: projection() });
    await engine.onShellUpdate(shell);
    expect(slot('B')).toMatchObject({ status: 'concluido', summary: 'Resumo do B', tokensUsed: 777, completedAt: stamp(), durationMs: 45_000 });
    expect(arena().status).toBe('pronta_comparacao');
  });

  it('conversa que não existe mais vira falha; leituras que falham seguidas também, sem travar para sempre', async () => {
    const { start, engine, slot, arena, fetchDetail } = setup();
    await start();
    fetchDetail.mockImplementation(async id => id === 't1' ? { ok: false, failure: 'not_found', message: '' } : { ok: false, failure: 'other', message: '' });
    await engine.onShellUpdate(shell);
    expect(slot('A')).toMatchObject({ status: 'falhou', lastError: expect.stringContaining('não existe mais') });
    for (let tick = 0; tick < 3; tick++) await engine.onShellUpdate(shell);
    expect(slot('B').status).toBe('rodando');
    expect(arena().status).toBe('rodando');
    await engine.onShellUpdate(shell);
    expect(slot('B')).toMatchObject({ status: 'falhou', lastError: expect.stringContaining('Não consegui ler') });
    expect(arena().status).toBe('pronta_comparacao');
  });

  it('conclui sem resumo (e sem semáforo) se a conversa terminou mas o detalhe não pôde ser lido', async () => {
    const { start, engine, slot, fetchDetail } = setup();
    await start();
    fetchDetail.mockResolvedValue({ ok: false, failure: 'other', message: '' });
    shell = { ...shell, threads: [done('t1', 'A'), member('t2', 'B')] };
    await engine.onShellUpdate(shell);
    await engine.onShellUpdate(shell);
    expect(slot('A').status).toBe('rodando');
    await engine.onShellUpdate(shell);
    expect(slot('A')).toMatchObject({ status: 'concluido', summary: '', trust: null, tokensUsed: null, changedFiles: 2,
      lastError: expect.stringContaining('resumo') });
  });

  it('só acompanha duelos em andamento', async () => {
    const { start, engine, fetchDetail, store, runT3 } = setup();
    const created = await start();
    store.save([{ ...created, status: 'pronta_comparacao' }]);
    await engine.onShellUpdate(shell);
    store.save([{ ...created, status: 'encerrada' }]);
    await engine.onShellUpdate(shell);
    expect(fetchDetail).not.toHaveBeenCalled();
    expect(runT3).toHaveBeenCalledTimes(2);
  });

  it('arenasNeedBackground só liga para duelos rodando', () => {
    expect(arenasNeedBackground([])).toBe(false);
    expect(arenasNeedBackground([{ status: 'pronta_comparacao' }, { status: 'encerrada' }, { status: 'cancelada' }])).toBe(false);
    expect(arenasNeedBackground([{ status: 'encerrada' }, { status: 'rodando' }])).toBe(true);
  });
});

describe('eleição do vencedor', () => {
  const commitMessage = 'CodeCraft Arena: Meu duelo (vencedor B)\n';
  const gitOf = (calls: { cwd: string; args: string[]; input?: string }[], name: string) => calls.filter(call => call.args[0] === name);

  it('merge: aplica o vencedor, limpa a pasta dele e descarta o perdedor com relatório', async () => {
    const { ready, engine, git, arena, markDeliverySettled, refresh } = setup();
    await ready();
    git.calls.length = 0;
    refresh.mockClear();
    const result = await engine.pickWinner({ arenaId: ID, slot: 'B', action: 'merge', cleanupLosers: true });
    const merge = gitOf(git.calls, 'merge');
    expect(merge).toEqual([{ cwd: 'C:/projeto', args: ['merge', '--no-ff', '--no-commit', branchOf('B')], input: undefined }]);
    expect(gitOf(git.calls, 'commit')).toEqual([{ cwd: 'C:/projeto', args: ['commit', '-F', '-'], input: commitMessage }]);
    expect(git.calls.filter(call => call.args[0] === 'worktree' || call.args[0] === 'branch').map(call => [call.args.join(' ')])).toEqual([
      [`worktree remove --force ${worktreeOf('B')}`], [`branch -d ${branchOf('B')}`],
      [`worktree remove --force ${worktreeOf('A')}`], [`branch -D ${branchOf('A')}`],
    ]);
    expect(result.cleanup).toEqual([{ slot: 'A', ok: true, message: 'Ramo isolado descartado com sucesso.' }]);
    expect(result.message).toBe('Ramo aplicado ao projeto principal com sucesso.');
    expect(arena()).toMatchObject({ status: 'encerrada', winnerSlot: 'B' });
    expect(arena().competitors.map(competitor => [competitor.slot, competitor.status, competitor.worktreePath])).toEqual([
      ['A', 'descartado', null], ['B', 'vencedor', null]]);
    expect(result.arena).toEqual(arena());
    expect(markDeliverySettled).toHaveBeenCalledWith({ threadId: 't2', branch: branchOf('B') }, 'merged');
    expect(markDeliverySettled).toHaveBeenCalledWith({ threadId: 't1', branch: branchOf('A') }, 'discarded');
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it('squash: junta com --squash e apaga o ramo do vencedor com -D', async () => {
    const { ready, engine, git, arena } = setup();
    await ready(trio);
    git.calls.length = 0;
    const result = await engine.pickWinner({ arenaId: ID, slot: 'C', action: 'squash', cleanupLosers: true });
    expect(gitOf(git.calls, 'merge')[0].args).toEqual(['merge', '--squash', branchOf('C')]);
    expect(gitOf(git.calls, 'commit')[0].input).toBe('CodeCraft Arena: Meu duelo (vencedor C)\n');
    expect(gitOf(git.calls, 'branch').map(call => call.args.join(' '))).toEqual(
      [`branch -D ${branchOf('C')}`, `branch -D ${branchOf('A')}`, `branch -D ${branchOf('B')}`]);
    expect(result.cleanup.map(report => [report.slot, report.ok])).toEqual([['A', true], ['B', true]]);
    expect(arena().competitors.map(competitor => competitor.status)).toEqual(['descartado', 'descartado', 'vencedor']);
  });

  it('merge sem limpar perdedores não mexe nas pastas deles', async () => {
    const { ready, engine, git, arena } = setup();
    await ready();
    git.calls.length = 0;
    const result = await engine.pickWinner({ arenaId: ID, slot: 'A', action: 'merge', cleanupLosers: false });
    expect(result.cleanup).toEqual([]);
    expect(git.calls.some(call => call.args.join(' ').includes(worktreeOf('B')))).toBe(false);
    expect(arena().competitors.map(competitor => [competitor.status, competitor.worktreePath])).toEqual([['vencedor', null], ['descartado', worktreeOf('B')]]);
  });

  it.each(['pr_only', 'keep_branch'] as const)('%s: mantém o ramo do vencedor e só limpa perdedores se pedido', async action => {
    const kept = setup();
    await kept.ready();
    kept.git.calls.length = 0;
    await kept.engine.pickWinner({ arenaId: ID, slot: 'A', action, cleanupLosers: false });
    expect(kept.git.calls).toEqual([]);
    expect(kept.arena()).toMatchObject({ status: 'encerrada', winnerSlot: 'A' });
    expect(kept.slot('A')).toMatchObject({ status: 'vencedor', worktreePath: worktreeOf('A') });
    expect(kept.slot('B').status).toBe('descartado');
    expect(kept.markDeliverySettled).not.toHaveBeenCalled();

    const cleaned = setup();
    await cleaned.ready();
    cleaned.git.calls.length = 0;
    await cleaned.engine.pickWinner({ arenaId: ID, slot: 'A', action, cleanupLosers: true });
    expect(cleaned.git.calls.filter(call => call.args[0] === 'merge' || call.args[0] === 'commit')).toEqual([]);
    expect(cleaned.git.calls.some(call => call.args.join(' ') === `worktree remove --force ${worktreeOf('A')}`)).toBe(false);
    expect(cleaned.git.calls.some(call => call.args.join(' ') === `worktree remove --force ${worktreeOf('B')}`)).toBe(true);
    expect(cleaned.slot('A').worktreePath).toBe(worktreeOf('A'));
  });

  it('nunca descarta um perdedor que aponta para a pasta ou o ramo do vencedor', async () => {
    const { start, engine, git, slot } = setup();
    await start();
    time += 60_000;
    shell = { ...shell, threads: [done('t1', 'A'), done('t2', 'A')] };
    await engine.onShellUpdate(shell);
    git.calls.length = 0;
    const result = await engine.pickWinner({ arenaId: ID, slot: 'A', action: 'keep_branch', cleanupLosers: true });
    expect(git.calls).toEqual([]);
    expect(result.cleanup).toEqual([{ slot: 'B', ok: false, message: expect.stringContaining('mesma pasta') }]);
    expect(slot('A')).toMatchObject({ status: 'vencedor', worktreePath: worktreeOf('A') });
  });

  it('conflito no merge: devolve os arquivos, não descarta ninguém e mantém o duelo aberto', async () => {
    const { ready, engine, git, arena } = setup((_cwd, args) => {
      if (args[0] === 'merge' && args[1] === '--no-ff') return { code: 1, stdout: '', stderr: 'conflito' };
      if (args[0] === 'diff' && args.includes('--diff-filter=U')) return ok('src/a.ts\0src/b.ts\0');
      return undefined;
    });
    await ready();
    const before = arena();
    git.calls.length = 0;
    const failure = await engine.pickWinner({ arenaId: ID, slot: 'B', action: 'merge', cleanupLosers: true }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ArenaError);
    expect(failure).toMatchObject({ status: 409, conflicts: ['src/a.ts', 'src/b.ts'], message: expect.stringContaining('conflito') });
    expect(git.calls.filter(call => call.args[0] === 'worktree' || call.args[0] === 'branch')).toEqual([]);
    expect(gitOf(git.calls, 'commit')).toEqual([]);
    expect(arena()).toEqual(before);
    expect(arena()).toMatchObject({ status: 'pronta_comparacao', winnerSlot: null });
  });

  it('falha ao descartar um perdedor vira aviso e não desfaz o merge nem impede os outros', async () => {
    const { ready, engine, git, arena } = setup((_cwd, args) =>
      args.join(' ') === `worktree remove --force ${worktreeOf('A')}` ? { code: 1, stdout: '', stderr: 'em uso' } : undefined);
    await ready(trio);
    git.calls.length = 0;
    const result = await engine.pickWinner({ arenaId: ID, slot: 'C', action: 'merge', cleanupLosers: true });
    expect(result.cleanup).toEqual([
      { slot: 'A', ok: false, message: 'Não consegui remover a pasta do ramo isolado.' },
      { slot: 'B', ok: true, message: 'Ramo isolado descartado com sucesso.' },
    ]);
    expect(arena()).toMatchObject({ status: 'encerrada', winnerSlot: 'C' });
    expect(arena().competitors.map(competitor => competitor.status)).toEqual(['descartado', 'descartado', 'vencedor']);
    expect(arena().competitors[0]).toMatchObject({ worktreePath: worktreeOf('A'), lastError: 'Não consegui remover a pasta do ramo isolado.' });
    expect(arena().competitors[1]).toMatchObject({ worktreePath: null, lastError: null });
    expect(gitOf(git.calls, 'merge')).toHaveLength(1);
  });

  it('um aviso do merge (limpeza parcial do vencedor) é repassado', async () => {
    const { ready, engine } = setup((_cwd, args) => args[0] === 'worktree' && args[1] === 'remove' && args[3] === worktreeOf('B')
      ? { code: 1, stdout: '', stderr: '' } : undefined);
    await ready();
    const result = await engine.pickWinner({ arenaId: ID, slot: 'B', action: 'merge', cleanupLosers: false });
    expect(result.warning).toContain('não consegui remover a pasta isolada');
  });

  it('dois pedidos simultâneos nunca elegem dois vencedores', async () => {
    const { ready, engine, git, arena } = setup();
    await ready();
    git.calls.length = 0;
    const [first, second] = await Promise.allSettled([
      engine.pickWinner({ arenaId: ID, slot: 'A', action: 'merge', cleanupLosers: true }),
      engine.pickWinner({ arenaId: ID, slot: 'B', action: 'merge', cleanupLosers: true }),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) });
    expect(gitOf(git.calls, 'merge')).toHaveLength(1);
    expect(arena()).toMatchObject({ status: 'encerrada', winnerSlot: 'A' });
    expect(arena().competitors.filter(competitor => competitor.status === 'vencedor')).toHaveLength(1);
    await expect(engine.pickWinner({ arenaId: ID, slot: 'B', action: 'merge', cleanupLosers: true })).rejects.toMatchObject({ status: 409 });
  });

  it('recusa por estado: inexistente (404), em andamento, perdedor que falhou e competidor inexistente', async () => {
    const { start, engine, git, store, arena } = setup();
    await expect(engine.pickWinner({ arenaId: 'nada', slot: 'A', action: 'merge', cleanupLosers: false })).rejects.toMatchObject({ status: 404 });
    await start({ competitors: trio });
    await expect(engine.pickWinner({ arenaId: ID, slot: 'A', action: 'merge', cleanupLosers: false })).rejects.toMatchObject({ status: 409 });
    const base = arena();
    store.save([{ ...base, status: 'pronta_comparacao', competitors: base.competitors.map(competitor =>
      ({ ...competitor, status: competitor.slot === 'C' ? 'falhou' : 'concluido' })) }]);
    git.calls.length = 0;
    await expect(engine.pickWinner({ arenaId: ID, slot: 'C', action: 'merge', cleanupLosers: false })).rejects.toMatchObject({ status: 409 });
    await expect(engine.pickWinner({ arenaId: ID, slot: 'D' as 'A', action: 'merge', cleanupLosers: false })).rejects.toMatchObject({ status: 400 });
    await expect(engine.pickWinner({ arenaId: ID, slot: 'A', action: 'rebase' as 'merge', cleanupLosers: false })).rejects.toMatchObject({ status: 400 });
    store.save([{ ...arena(), competitors: arena().competitors.slice(0, 2) }]);
    await expect(engine.pickWinner({ arenaId: ID, slot: 'C', action: 'merge', cleanupLosers: false })).rejects.toMatchObject({ status: 400 });
    expect(git.calls).toEqual([]);
  });

  it('perdedor que falhou antes de ter pasta isolada não gera erro de limpeza', async () => {
    const { start, runT3, engine, git, arena } = setup();
    runT3.mockResolvedValueOnce({ code: 0, stdout: JSON.stringify({ threadId: 't1' }), stderr: '' }).mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'x' });
    await start();
    shell = { ...shell, threads: [done('t1', 'A')] };
    await engine.onShellUpdate(shell);
    expect(arena().status).toBe('pronta_comparacao');
    git.calls.length = 0;
    const result = await engine.pickWinner({ arenaId: ID, slot: 'A', action: 'squash', cleanupLosers: true });
    expect(result.cleanup).toEqual([{ slot: 'B', ok: true, message: 'Não havia pasta isolada para limpar.' }]);
    expect(arena().competitors.map(competitor => competitor.status)).toEqual(['vencedor', 'descartado']);
  });
});

describe('cancelamento', () => {
  const stop = (threadId: string) => ({ type: 'thread.stop', threadId, reason: 'Duelo cancelado pelo comandante.' });

  it('para os threads ativos e marca a arena como cancelada, sem tocar nas pastas por padrão', async () => {
    const { start, engine, sendCommand, git, arena, refresh } = setup();
    await start({ competitors: trio });
    shell = { ...shell, threads: [member('t1', 'A'), member('t2', 'B', { pendingRuntimeRequest: { id: 'r', kind: 'user_input' } }), done('t3', 'C')] };
    await engine.onShellUpdate(shell);
    git.calls.length = 0;
    refresh.mockClear();
    const result = await engine.cancelArena(ID);
    expect(sendCommand.mock.calls.map(([command]) => command)).toEqual([stop('t1'), stop('t2')]);
    expect(result).toMatchObject({ warnings: [], cleanup: [], arena: { status: 'cancelada' } });
    expect(arena().competitors.map(competitor => competitor.status)).toEqual(['descartado', 'descartado', 'concluido']);
    expect(git.calls).toEqual([]);
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it('com limpeza, descarta as pastas isoladas de todos os competidores', async () => {
    const { start, engine, git, arena } = setup();
    await start({ competitors: trio });
    shell = { ...shell, threads: [member('t1', 'A'), member('t2', 'B'), done('t3', 'C')] };
    await engine.onShellUpdate(shell);
    git.calls.length = 0;
    const result = await engine.cancelArena(ID, true);
    expect(result.cleanup.map(report => [report.slot, report.ok])).toEqual([['A', true], ['B', true], ['C', true]]);
    expect(git.calls.filter(call => call.args[0] === 'worktree').map(call => call.args[3])).toEqual([worktreeOf('A'), worktreeOf('B'), worktreeOf('C')]);
    expect(arena().competitors.every(competitor => competitor.worktreePath === null)).toBe(true);
  });

  it('com limpeza logo após abrir, usa a pasta isolada que o shell já informa', async () => {
    const { start, engine, git, arena } = setup();
    await start();
    shell = { ...shell, threads: [member('t1', 'A'), member('t2', 'B')] };
    git.calls.length = 0;
    const result = await engine.cancelArena(ID, true);
    expect(result.cleanup.map(report => [report.slot, report.ok])).toEqual([['A', true], ['B', true]]);
    expect(git.calls.filter(call => call.args[0] === 'worktree').map(call => call.args[3])).toEqual([worktreeOf('A'), worktreeOf('B')]);
    expect(arena().competitors.every(competitor => competitor.worktreePath === null)).toBe(true);
  });

  it('é idempotente: cancelar de novo não para nada nem mexe no Git', async () => {
    const { start, engine, sendCommand, git, saveSpy } = setup();
    await start();
    shell = { ...shell, threads: [member('t1', 'A'), member('t2', 'B')] };
    await engine.onShellUpdate(shell);
    await engine.cancelArena(ID);
    sendCommand.mockClear();
    git.calls.length = 0;
    saveSpy.mockClear();
    expect(await engine.cancelArena(ID, true)).toMatchObject({ arena: { status: 'cancelada' }, warnings: [], cleanup: [] });
    expect(sendCommand).not.toHaveBeenCalled();
    expect(git.calls).toEqual([]);
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('se o T3 Code não confirma a parada, cancela mesmo assim e avisa; erro de rede também', async () => {
    const { start, engine, sendCommand, arena } = setup();
    await start();
    sendCommand.mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce(new Error('offline'));
    const result = await engine.cancelArena(ID);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('competidor A');
    expect(arena().status).toBe('cancelada');
  });

  it('recusa duelo inexistente (404) e duelo já encerrado (409)', async () => {
    const { ready, engine } = setup();
    await expect(engine.cancelArena('nada')).rejects.toMatchObject({ status: 404 });
    await ready();
    await engine.pickWinner({ arenaId: ID, slot: 'A', action: 'keep_branch', cleanupLosers: false });
    await expect(engine.cancelArena(ID)).rejects.toMatchObject({ status: 409 });
  });
});
