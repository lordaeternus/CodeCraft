import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunnerProcessView, WorldState } from '../shared/types';
import type { RunnerStreamHandlers } from './api';

const api = vi.hoisted(() => ({
  connectRunnerStream: vi.fn(),
  fetchRunnerList: vi.fn(),
  fetchRunnerLogs: vi.fn(),
  startRunnerScript: vi.fn(),
  stopRunnerProcess: vi.fn(),
}));
vi.mock('./api', () => api);

import { subscribeChatDraft } from './chatDraft';
import {
  effectiveRunId, ensureRunnerLogs, holdRunnerStream, ingestProcesses, initRunner, loadRunnerLogs, resetRunnerForTests, runScript, runnerState, sendErrorToAi, stopScript,
} from './runnerStore';
import { store } from './store';

const proc = (over: Partial<RunnerProcessView> = {}): RunnerProcessView => ({
  runId: 'r1', projectId: 'p1', projectTitle: 'CodeCraft', cwd: 'C:/x', branch: 'main', threadId: null, scriptId: 'npm:dev', scriptName: 'dev',
  status: 'running', exitCode: null, startedAt: '2026-12-06T12:00:00.000Z', endedAt: null, previewUrls: [], lineCount: 0, ...over,
});

let handlers: RunnerStreamHandlers;
let stops: ReturnType<typeof vi.fn>[];

beforeEach(() => {
  vi.useFakeTimers();
  stops = [];
  api.connectRunnerStream.mockReset().mockImplementation((given: RunnerStreamHandlers) => {
    handlers = given;
    const stop = vi.fn();
    stops.push(stop);
    return stop;
  });
  api.fetchRunnerList.mockReset().mockResolvedValue({ ok: true, processes: [] });
  api.fetchRunnerLogs.mockReset();
  api.startRunnerScript.mockReset();
  api.stopRunnerProcess.mockReset();
  resetRunnerForTests();
  store.set({ runnerOpen: false, runnerSelectedRunId: null, runnerRunningProjects: [], selection: null, splitThreadId: null, toasts: [] }, false);
});

afterEach(() => {
  resetRunnerForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('conexão com o fluxo da Forja', () => {
  it('uma conexão que entrega processos na hora (como o demo) não reabre a conexão em laço', () => {
    api.connectRunnerStream.mockImplementation((given: RunnerStreamHandlers) => {
      handlers = given;
      // Cada entrega cria um estado novo: sem a trava, setState → syncStream → nova conexão → nova entrega, até estourar a pilha.
      given.onProcess(proc({ runId: `r${api.connectRunnerStream.mock.calls.length}`, previewUrls: ['http://localhost:5173/'] }));
      given.onOpen();
      const stop = vi.fn();
      stops.push(stop);
      return stop;
    });
    initRunner();
    store.set({ runnerOpen: true });
    expect(api.connectRunnerStream).toHaveBeenCalledTimes(1);
    expect(Object.keys(runnerState.get().processes)).toEqual(['r1']);
  });

  it('só conecta com o drawer aberto e fecha quando ele fecha sem nada rodando', () => {
    initRunner();
    expect(api.connectRunnerStream).not.toHaveBeenCalled();
    store.set({ runnerOpen: true });
    expect(api.connectRunnerStream).toHaveBeenCalledTimes(1);
    store.set({ runnerOpen: false });
    expect(stops[0]).toHaveBeenCalledTimes(1);
  });

  it('um processo rodando mantém a conexão com o drawer fechado e, ao terminar, ela se fecha', () => {
    initRunner();
    ingestProcesses([proc()]);
    expect(api.connectRunnerStream).toHaveBeenCalledTimes(1);
    expect(store.get().runnerRunningProjects).toEqual(['p1']);
    handlers.onProcess(proc({ status: 'exited', exitCode: 0, endedAt: '2026-12-06T12:01:00.000Z' }));
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(store.get().runnerRunningProjects).toEqual([]);
  });

  it('segurar o fluxo (verificação real) abre a conexão e soltar fecha, mesmo se solto duas vezes', () => {
    const release = holdRunnerStream();
    expect(api.connectRunnerStream).toHaveBeenCalledTimes(1);
    const other = holdRunnerStream();
    release();
    release();
    expect(stops[0]).not.toHaveBeenCalled();
    other();
    expect(stops[0]).toHaveBeenCalledTimes(1);
  });

  it('a lista inicial do servidor entra na ordem certa e não abre conexão se nada roda', async () => {
    api.fetchRunnerList.mockResolvedValue({ ok: true, processes: [proc({ runId: 'novo', status: 'exited', startedAt: '2026-12-06T12:05:00.000Z' }), proc({ runId: 'velho', status: 'failed', startedAt: '2026-12-06T11:00:00.000Z' })] });
    initRunner();
    await vi.advanceTimersByTimeAsync(0);
    expect(Object.keys(runnerState.get().processes).sort()).toEqual(['novo', 'velho']);
    expect(api.connectRunnerStream).not.toHaveBeenCalled();
  });

  it('falha ao listar não derruba nada', async () => {
    api.fetchRunnerList.mockRejectedValue(new Error('offline'));
    initRunner();
    await vi.advanceTimersByTimeAsync(0);
    expect(runnerState.get().processes).toEqual({});
  });
});

describe('linhas de log agrupadas', () => {
  it('várias linhas do fluxo viram uma só atualização do estado', async () => {
    initRunner();
    ingestProcesses([proc()]);
    const seen = vi.fn();
    const unsubscribe = runnerState.subscribe(seen);
    for (let index = 0; index < 50; index++) handlers.onLog({ runId: 'r1', line: `l${index}` });
    expect(seen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(runnerState.get().logs.r1.lines).toHaveLength(50);
    unsubscribe();
  });

  it('um log de 1000 linhas não passa do teto mesmo chegando aos poucos', async () => {
    initRunner();
    ingestProcesses([proc()]);
    for (let index = 0; index < 1200; index++) handlers.onLog({ runId: 'r1', line: `l${index}` });
    await vi.advanceTimersByTimeAsync(300);
    expect(runnerState.get().logs.r1.lines).toHaveLength(1000);
    expect(runnerState.get().logs.r1.lines.at(-1)).toBe('l1199');
  });
});

describe('histórico e reconexão', () => {
  it('ao carregar o histórico, junta o que o fluxo entregou nesse meio-tempo sem repetir', async () => {
    initRunner();
    ingestProcesses([proc()]);
    let resolve!: (value: unknown) => void;
    api.fetchRunnerLogs.mockReturnValue(new Promise(done => { resolve = done; }));
    const loading = loadRunnerLogs('r1');
    handlers.onLog({ runId: 'r1', line: 'b' });
    handlers.onLog({ runId: 'r1', line: 'c' });
    await vi.advanceTimersByTimeAsync(300);
    expect(runnerState.get().logs.r1).toBeUndefined();
    resolve({ ok: true, process: proc({ lineCount: 2 }), lines: ['a', 'b'] });
    await loading;
    expect(runnerState.get().logs.r1).toMatchObject({ lines: ['a', 'b', 'c'], loaded: true });
  });

  it('foto atrasada do /logs (ainda "rodando") não desfaz o fim que o fluxo já entregou', async () => {
    initRunner();
    ingestProcesses([proc()]);
    let resolve!: (value: unknown) => void;
    api.fetchRunnerLogs.mockReturnValue(new Promise(done => { resolve = done; }));
    const loading = loadRunnerLogs('r1');
    handlers.onProcess(proc({ status: 'failed', exitCode: 1, endedAt: '2026-12-06T12:01:00.000Z', previewUrls: ['http://localhost:5173/'] }));
    resolve({ ok: true, process: proc(), lines: ['a'] });
    await loading;
    expect(runnerState.get().processes.r1).toMatchObject({ status: 'failed', exitCode: 1, previewUrls: ['http://localhost:5173/'] });
  });

  it('linhas ainda na fila do quadro quando o /logs responde não aparecem duas vezes', async () => {
    initRunner();
    ingestProcesses([proc()]);
    let resolve!: (value: unknown) => void;
    api.fetchRunnerLogs.mockReturnValue(new Promise(done => { resolve = done; }));
    const loading = loadRunnerLogs('r1');
    handlers.onLog({ runId: 'r1', line: 'b' });
    resolve({ ok: true, process: proc(), lines: ['a', 'b'] });
    await loading;
    await vi.advanceTimersByTimeAsync(300);
    expect(runnerState.get().logs.r1.lines).toEqual(['a', 'b']);
  });

  it('não pede o mesmo histórico duas vezes ao mesmo tempo, nem de novo depois de carregado', async () => {
    ingestProcesses([proc()]);
    api.fetchRunnerLogs.mockResolvedValue({ ok: true, process: proc(), lines: ['a'] });
    ensureRunnerLogs('r1');
    ensureRunnerLogs('r1');
    await vi.advanceTimersByTimeAsync(0);
    ensureRunnerLogs('r1');
    ensureRunnerLogs('desconhecido');
    ensureRunnerLogs(null);
    expect(api.fetchRunnerLogs).toHaveBeenCalledTimes(1);
  });

  it('ao reconectar com o drawer aberto, recarrega o log do processo selecionado', async () => {
    initRunner();
    ingestProcesses([proc(), proc({ runId: 'r2', projectId: 'p2' })]);
    store.set({ runnerOpen: true, runnerSelectedRunId: 'r2' });
    api.fetchRunnerLogs.mockResolvedValue({ ok: true, process: proc({ runId: 'r2' }), lines: ['x'] });
    handlers.onOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.fetchRunnerLogs).toHaveBeenCalledWith('r2');
    expect(runnerState.get().logs.r2.lines).toEqual(['x']);
    // Segunda conexão: o que já estava carregado é marcado para recarregar.
    handlers.onOpen();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.fetchRunnerLogs).toHaveBeenCalledTimes(2);
  });

  it('histórico que falha deixa as linhas que o fluxo já trouxe', async () => {
    initRunner();
    ingestProcesses([proc()]);
    api.fetchRunnerLogs.mockRejectedValue(new Error('x'));
    const loading = loadRunnerLogs('r1');
    handlers.onLog({ runId: 'r1', line: 'viva' });
    await vi.advanceTimersByTimeAsync(300);
    await loading;
    expect(runnerState.get().logs.r1.lines).toEqual(['viva']);
  });

  it('o processo mostrado é o escolhido ou, sem escolha, o mais recente', () => {
    ingestProcesses([proc({ runId: 'a', status: 'exited', startedAt: '2026-12-06T11:00:00.000Z' }), proc({ runId: 'b', startedAt: '2026-12-06T12:00:00.000Z' })]);
    expect(effectiveRunId()).toBe('b');
    store.set({ runnerSelectedRunId: 'a' });
    expect(effectiveRunId()).toBe('a');
    store.set({ runnerSelectedRunId: 'sumiu' });
    expect(effectiveRunId()).toBe('b');
  });
});

describe('ações', () => {
  it('rodar um script abre o drawer nele e guarda o processo', async () => {
    api.startRunnerScript.mockResolvedValue({ ok: true, data: proc({ runId: 'novo' }) });
    expect(await runScript({ projectId: 'p1', scriptName: 'dev' })).toBe(true);
    expect(api.startRunnerScript).toHaveBeenCalledWith({ projectId: 'p1', scriptName: 'dev' });
    expect(store.get()).toMatchObject({ runnerOpen: true, runnerSelectedRunId: 'novo', runnerRunningProjects: ['p1'] });
    expect(runnerState.get().processes.novo).toBeDefined();
  });

  it('recusa do servidor vira aviso e não abre nada', async () => {
    api.startRunnerScript.mockResolvedValue({ ok: false, status: 409, error: 'Já há 6 scripts rodando.' });
    expect(await runScript({ projectId: 'p1', scriptName: 'dev' })).toBe(false);
    expect(store.get().runnerOpen).toBe(false);
    expect(store.get().toasts.at(-1)).toMatchObject({ text: 'Já há 6 scripts rodando.', tone: 'erro' });
  });

  it('parar mostra o erro do servidor, se houver', async () => {
    api.stopRunnerProcess.mockResolvedValue({ ok: false, status: 500, error: 'Falhou.' });
    await stopScript('r1');
    expect(api.stopRunnerProcess).toHaveBeenCalledWith('r1');
    expect(store.get().toasts.at(-1)).toMatchObject({ text: 'Falhou.', tone: 'erro' });
  });
});

describe('Enviar erro para a IA', () => {
  const failed = proc({ status: 'failed', exitCode: 1, scriptName: 'test', endedAt: '2026-12-06T12:01:00.000Z' });
  const world = {
    allHeroes: [{ id: 'h1', projectId: 'p1', canMessage: true }], projects: [{ id: 'p1', threads: [] }],
  } as unknown as WorldState;
  let storage: Map<string, string>;
  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
    store.set({ world });
  });

  it('sem conversa do projeto, abre a Nova missão com o título e o bloco prontos', () => {
    store.set({ world: { ...world, allHeroes: [] } });
    ingestProcesses([failed]);
    sendErrorToAi('r1');
    const { selection } = store.get();
    expect(selection).toMatchObject({ kind: 'mission', projectId: 'p1', draftTitle: 'Corrigir erro em test' });
    expect(selection?.kind === 'mission' && selection.draftText).toContain('`npm run test`');
  });

  it('com a conversa do projeto aberta no painel, o bloco entra no rascunho dela e nada é enviado', () => {
    ingestProcesses([failed]);
    store.set({ selection: { kind: 'hero', id: 'h1' } });
    const inbox = vi.fn().mockReturnValue(true);
    const unsubscribe = subscribeChatDraft('h1', inbox);
    sendErrorToAi('r1');
    expect(inbox).toHaveBeenCalledTimes(1);
    expect(inbox.mock.calls[0][0]).toContain('código de saída 1');
    expect(store.get().selection).toEqual({ kind: 'hero', id: 'h1' });
    unsubscribe();
  });

  it('processo ligado a uma conversa fechada: guarda no rascunho e abre a conversa', () => {
    ingestProcesses([{ ...failed, threadId: 't7' }]);
    sendErrorToAi('r1');
    expect(storage.get('guarnicao.draft.t7')).toContain('`npm run test`');
    expect(store.get().selection).toEqual({ kind: 'hero', id: 't7' });
  });

  it('rascunho cheio vira aviso, sem abrir nada', () => {
    ingestProcesses([{ ...failed, threadId: 't7' }]);
    storage.set('guarnicao.draft.t7', 'x'.repeat(19_999));
    sendErrorToAi('r1');
    expect(store.get().selection).toBeNull();
    expect(store.get().toasts.at(-1)).toMatchObject({ tone: 'erro' });
  });

  it('processo desconhecido não faz nada', () => {
    sendErrorToAi('nada');
    expect(store.get().selection).toBeNull();
  });
});
